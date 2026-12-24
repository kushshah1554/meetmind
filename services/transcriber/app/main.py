import logging
import os
import tempfile
import threading
import time
from contextlib import asynccontextmanager, contextmanager
from typing import Annotated

import boto3
import numpy as np
from botocore.config import Config
from botocore.exceptions import ClientError
from fastapi import FastAPI, HTTPException, Request
from faster_whisper import WhisperModel, decode_audio
from pydantic import BaseModel, Field

# The service has no login, so it only reads the audio the worker makes, never any other object.
AUDIO_KEY = r"^workspaces/[0-9a-f-]{36}/meetings/[0-9a-f-]{36}/(audio|chunks/[0-9]+)\.webm$"


log = logging.getLogger("uvicorn.error")


def load_diarizer():
    """Who spoke when, or None. Needs `uv sync --group diarize` and an accepted HF licence."""
    # pyannote reports usage to its authors unless told not to.
    os.environ.setdefault("PYANNOTE_METRICS_ENABLED", "0")
    try:
        import torch
        from pyannote.audio import Pipeline

        pipeline = Pipeline.from_pretrained(
            "pyannote/speaker-diarization-community-1", token=os.getenv("HF_TOKEN") or None
        )
        if pipeline is None:
            raise RuntimeError("the model could not be downloaded")
    except Exception:
        # Transcription must still work without it.
        log.exception("Speaker diarization is unavailable")
        return None

    def turns(path: str) -> list[tuple[float, float, str]]:
        # Decoded here so pyannote does not need its own audio libraries.
        waveform = torch.from_numpy(decode_audio(path, sampling_rate=16000))[None]
        output = pipeline({"waveform": waveform, "sample_rate": 16000})
        # "exclusive" has one speaker at a time, which is what a transcript can show.
        annotation = output.exclusive_speaker_diarization
        return [(t.start, t.end, str(who)) for t, _, who in annotation.itertracks(yield_label=True)]

    return turns


RERANK_MODEL = "BAAI/bge-reranker-base"


def load_reranker():
    """How well each text answers a query. The first call downloads about 1.1 GB."""
    import onnxruntime
    from huggingface_hub import hf_hub_download
    from tokenizers import Tokenizer

    session = onnxruntime.InferenceSession(
        hf_hub_download(RERANK_MODEL, "onnx/model.onnx"), providers=["CPUExecutionProvider"]
    )
    tokenizer = Tokenizer.from_file(hf_hub_download(RERANK_MODEL, "tokenizer.json"))
    tokenizer.enable_truncation(512)
    tokenizer.enable_padding(pad_id=1, pad_token="<pad>")

    def score(query: str, documents: list[str]) -> list[float]:
        scores: list[float] = []
        # A few at a time, to keep memory low.
        for i in range(0, len(documents), 4):
            batch = tokenizer.encode_batch([(query, text) for text in documents[i : i + 4]])
            inputs = {
                "input_ids": np.array([e.ids for e in batch], dtype=np.int64),
                "attention_mask": np.array([e.attention_mask for e in batch], dtype=np.int64),
            }
            scores += session.run(None, inputs)[0][:, 0].tolist()
        return scores

    return score


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Loaded once: it takes seconds and a lot of memory. The first run downloads it.
    app.state.model = WhisperModel(
        os.getenv("WHISPER_MODEL", "base"),
        device=os.getenv("WHISPER_DEVICE", "cpu"),
        compute_type=os.getenv("WHISPER_COMPUTE_TYPE", "int8"),
    )
    app.state.s3 = boto3.client(
        "s3",
        endpoint_url=os.environ["S3_ENDPOINT"],
        aws_access_key_id=os.environ["S3_ACCESS_KEY_ID"],
        aws_secret_access_key=os.environ["S3_SECRET_ACCESS_KEY"],
        region_name=os.getenv("S3_REGION", "us-east-1"),
        config=Config(s3={"addressing_style": "path"}),
    )
    app.state.bucket = os.environ["S3_BUCKET"]
    app.state.diarizer = load_diarizer() if os.getenv("DIARIZE") == "true" else None
    # Loaded on first use: most installs leave reranking off.
    app.state.reranker = None
    yield


app = FastAPI(title="MeetMind transcriber", lifespan=lifespan)


@app.middleware("http")
async def log_timing(request: Request, call_next):
    """One line per request with the worker's trace id, to find a slow chunk in the trace."""
    started = time.perf_counter()
    response = await call_next(request)
    # traceparent is "00-<trace id>-<span id>-01"; only ids and times are logged, never content.
    trace_id = request.headers.get("traceparent", "-").split("-")[1:2] or ["-"]
    log.info(
        "%s %s -> %s in %.1fs trace=%s",
        request.method,
        request.url.path,
        response.status_code,
        time.perf_counter() - started,
        trace_id[0],
    )
    return response


# One transcription at a time: each already uses every core, and memory is tight.
busy = threading.Lock()
# Its own lock, so that a search never waits for a transcription to finish.
reranking = threading.Lock()


class TranscribeRequest(BaseModel):
    storage_key: Annotated[str, Field(pattern=AUDIO_KEY)]
    language: Annotated[str, Field(pattern=r"^[a-z]{2,3}$")] | None = None
    # Where this chunk starts in the meeting; added to every timestamp returned.
    offset_ms: Annotated[int, Field(ge=0)] = 0


class Word(BaseModel):
    start_ms: int
    end_ms: int
    word: str
    probability: float


class Segment(BaseModel):
    start_ms: int
    end_ms: int
    text: str
    avg_logprob: float
    words: list[Word]


class Transcript(BaseModel):
    language: str
    segments: list[Segment]


@contextmanager
def downloaded(state, storage_key: str):
    with tempfile.TemporaryDirectory(prefix="meetmind-transcribe-") as directory:
        path = os.path.join(directory, "audio.webm")
        try:
            state.s3.download_file(state.bucket, storage_key, path)
        except ClientError as error:
            if error.response["Error"]["Code"] in ("404", "NoSuchKey"):
                raise HTTPException(404, "No such audio file") from error
            raise
        yield path


class DiarizeRequest(BaseModel):
    storage_key: Annotated[str, Field(pattern=AUDIO_KEY)]


class Turn(BaseModel):
    start_ms: int
    end_ms: int
    speaker: str


class Diarization(BaseModel):
    turns: list[Turn]


@app.get("/healthz")
def healthz() -> dict[str, str]:
    return {"status": "ok"}


# A plain `def`, so FastAPI runs it in a thread and /healthz keeps answering.
@app.post("/transcribe")
def transcribe(body: TranscribeRequest, request: Request) -> Transcript:
    state = request.app.state

    def ms(seconds: float) -> int:
        return body.offset_ms + round(seconds * 1000)

    with downloaded(state, body.storage_key) as path:
        with busy:
            try:
                segments, info = state.model.transcribe(
                    path, language=body.language, vad_filter=True, word_timestamps=True
                )
            except ValueError as error:
                if body.language is None:
                    raise
                raise HTTPException(422, "Unsupported language") from error
            # `segments` is lazy: the work happens while it is read, so read it under the lock.
            return Transcript(
                language=info.language,
                segments=[
                    Segment(
                        start_ms=ms(s.start),
                        end_ms=ms(s.end),
                        text=s.text.strip(),
                        avg_logprob=s.avg_logprob,
                        words=[
                            Word(
                                start_ms=ms(w.start),
                                end_ms=ms(w.end),
                                word=w.word.strip(),
                                probability=w.probability,
                            )
                            for w in s.words or []
                        ],
                    )
                    for s in segments
                ],
            )


# Given the whole recording, not a chunk, so that a person keeps one label throughout.
@app.post("/diarize")
def diarize(body: DiarizeRequest, request: Request) -> Diarization:
    state = request.app.state
    if state.diarizer is None:
        raise HTTPException(503, "Speaker diarization is not available")
    with downloaded(state, body.storage_key) as path, busy:
        turns = state.diarizer(path)
    return Diarization(
        turns=[
            Turn(start_ms=round(start * 1000), end_ms=round(end * 1000), speaker=speaker)
            for start, end, speaker in turns
        ]
    )


class RerankRequest(BaseModel):
    query: Annotated[str, Field(min_length=1, max_length=1000)]
    documents: Annotated[
        list[Annotated[str, Field(max_length=8000)]], Field(min_length=1, max_length=20)
    ]


class Scores(BaseModel):
    scores: list[float]


@app.post("/rerank")
def rerank(body: RerankRequest, request: Request) -> Scores:
    state = request.app.state
    with reranking:
        if state.reranker is None:
            state.reranker = load_reranker()
        return Scores(scores=state.reranker(body.query, body.documents))
