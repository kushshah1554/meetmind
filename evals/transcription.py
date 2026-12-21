"""Word error rate and speed of each transcription model, on 10 minutes of five AMI meetings.

Each meeting's headset segments are put back on one timeline and mixed, which is what a
recording of the room sounds like (people talk over each other). The reference is every
word of those segments in order of when it was said.

Run from services/transcriber:  uv run python ../../evals/transcription.py OUT.json
Models: Whisper `base` and `small` here on the CPU (int8, as the service runs them), and
Groq's `whisper-large-v3-turbo` when GROQ_API_KEY is set. Both sides are put through Whisper's
English text normalizer (numbers, spelling, fillers), so only real mistakes count.
"""

import io
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
import wave
from pathlib import Path

import jiwer
import numpy as np
import pyarrow.parquet as pq
from faster_whisper import WhisperModel, decode_audio
from whisper_normalizer.english import EnglishTextNormalizer

HERE = Path(__file__).parent
DATA = HERE / "data" / "ami"
normalize = EnglishTextNormalizer()


RATE = 16_000
EXCERPT_S = 600


def excerpt(meeting: str, shard: int):
    """(samples, reference text) of the first 10 minutes of a meeting."""
    table = pq.read_table(
        HERE / "data" / "hf" / f"ihm-test-{shard}.parquet",
        filters=[("meeting_id", "=", meeting), ("begin_time", "<", EXCERPT_S)],
    )
    rows = sorted(table.to_pylist(), key=lambda r: r["begin_time"])
    mix = np.zeros(EXCERPT_S * RATE + 30 * RATE, dtype=np.float32)
    for r in rows:
        samples = decode_audio(io.BytesIO(r["audio"]["bytes"]), sampling_rate=RATE)
        at = round(r["begin_time"] * RATE)
        mix[at : at + len(samples)] += samples[: len(mix) - at]
    mix = mix[: EXCERPT_S * RATE]
    return mix / max(1.0, float(np.abs(mix).max())), " ".join(r["text"] for r in rows)


def local(name: str):
    model = WhisperModel(name, device="cpu", compute_type="int8")

    def run(samples) -> str:
        segments, _ = model.transcribe(samples, vad_filter=True)  # the service's settings
        return " ".join(s.text for s in segments)

    return run


def groq(samples) -> str:
    boundary = uuid.uuid4().hex
    parts = [("model", "whisper-large-v3-turbo"), ("response_format", "json"), ("language", "en")]
    body = b"".join(
        f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
        for k, v in parts
    )
    wav = io.BytesIO()
    with wave.open(wav, "wb") as w:
        w.setnchannels(1), w.setsampwidth(2), w.setframerate(RATE)
        w.writeframes((samples * 32767).astype(np.int16).tobytes())
    body += (
        (
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="file"; filename="meeting.wav"\r\n'
            "Content-Type: audio/wav\r\n\r\n"
        ).encode()
        + wav.getvalue()
        + f"\r\n--{boundary}--\r\n".encode()
    )
    request = urllib.request.Request(
        "https://api.groq.com/openai/v1/audio/transcriptions",
        body,
        {
            "Authorization": f"Bearer {os.environ['GROQ_API_KEY']}",
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "User-Agent": "meetmind-eval",
        },
    )
    for attempt in range(1, 6):
        try:
            return json.load(urllib.request.urlopen(request, timeout=300))["text"]
        except urllib.error.HTTPError as error:
            if error.code != 429 or attempt == 5:
                raise
            time.sleep(float(error.headers.get("retry-after", 30)))
    raise RuntimeError("unreachable")


def main(out_path: str):
    manifest = json.loads((HERE / "ami.json").read_text())
    meetings = {m["id"]: m["wer"] for m in manifest["meetings"] if m.get("wer")}
    excerpts = {meeting: excerpt(meeting, shard) for meeting, shard in meetings.items()}
    models = {"whisper-base": lambda: local("base"), "whisper-small": lambda: local("small")}
    if os.environ.get("GROQ_API_KEY"):
        models["groq-large-v3-turbo"] = lambda: groq
    else:
        print("GROQ_API_KEY is not set: Groq is left out", file=sys.stderr)

    results = {}
    for name, make in models.items():
        run = make()
        refs, hyps, rows, spent, audio_s = [], [], [], 0.0, 0.0
        for meeting, (samples, text) in excerpts.items():
            ref = normalize(text)
            start = time.perf_counter()
            hyp = normalize(run(samples))
            took, length = time.perf_counter() - start, len(samples) / RATE
            spent, audio_s = spent + took, audio_s + length
            refs.append(ref)
            hyps.append(hyp)
            rows.append(
                {
                    "meeting": meeting,
                    "wer": round(jiwer.wer(ref, hyp), 4),
                    "refWords": len(ref.split()),
                    "rtf": round(took / length, 3),
                }
            )
            print(
                f"{name} {meeting}: WER {rows[-1]['wer']:.3f}, RTF {rows[-1]['rtf']}",
                file=sys.stderr,
            )
        # One WER over all the words, so that a long meeting counts for more than a short one.
        results[name] = {
            "wer": round(jiwer.wer(refs, hyps), 4),
            "rtf": round(spent / audio_s, 3),
            "meetings": rows,
            "where": "api (Groq servers)" if name.startswith("groq") else "this machine, CPU, int8",
        }
    Path(out_path).write_text(
        json.dumps(
            {"audioSeconds": round(audio_s), "meetings": list(meetings), "models": results},
            indent=1,
        )
    )


if __name__ == "__main__":
    main(sys.argv[1])
