"""Downloads what the evals need from the AMI corpus (CC BY 4.0) into evals/data/ami/.

Per meeting: transcript.json (the whole meeting as utterances) and labels.json (the human
written abstract, actions and decisions). The audio for the WER check is a Hugging Face shard
of the same corpus, kept in evals/data/hf/. Existing files are kept.
"""

import json
import sys
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

HERE = Path(__file__).parent
DATA = HERE / "data" / "ami"
ANNOTATIONS = "https://groups.inf.ed.ac.uk/ami/AMICorpusAnnotations/ami_public_manual_1.6.2.zip"
SHARD = "https://huggingface.co/datasets/edinburghcstr/ami/resolve/main/ihm/test-0000{n}-of-00004.parquet"
NITE = "{http://nite.sourceforge.net/}"
GAP_S = 1.0  # a pause this long ends an utterance


def words(zf: zipfile.ZipFile, meeting: str):
    """(start, end, speaker, text) of every spoken word, punctuation kept apart."""
    out = []
    for name in sorted(
        n for n in zf.namelist() if f"words/{meeting}." in n and n.endswith(".words.xml")
    ):
        speaker = name.split(".")[-3]
        for el in ET.fromstring(zf.read(name)):
            if el.tag != "w" or el.get("starttime") is None or not (el.text or "").strip():
                continue
            out.append(
                (
                    float(el.get("starttime")),
                    float(el.get("endtime")),
                    speaker,
                    el.text.strip(),
                    el.get("punc") == "true",
                )
            )
    return sorted(out)


def utterances(spoken):
    """Words of one speaker up to a sentence end or a long pause, as one line."""
    lines, open_ = [], {}
    for start, end, speaker, text, punc in spoken:
        cur = open_.get(speaker)
        if cur and start - cur["endMs"] / 1000 > GAP_S:
            lines.append(open_.pop(speaker))
            cur = None
        if cur is None:
            if punc:
                continue
            cur = open_[speaker] = {
                "startMs": round(start * 1000),
                "endMs": round(end * 1000),
                "speaker": speaker,
                "text": text,
            }
        else:
            cur["text"] += text if punc else " " + text
            cur["endMs"] = round(end * 1000)
        if punc and text in ".?!":
            lines.append(open_.pop(speaker))
    lines += open_.values()
    return sorted(lines, key=lambda line: line["startMs"])


def download(url: str, dest: Path, tries: int = 12):
    """The mirror answers 503 now and then, so it is asked again, politely."""
    for n in range(1, tries + 1):
        try:
            urllib.request.urlretrieve(url, dest)
            return
        except urllib.error.HTTPError as error:
            if error.code < 500 or n == tries:
                raise
            print(f"  {error.code}, trying again in {15 * n}s", file=sys.stderr)
            time.sleep(15 * n)


def sentences(xml: bytes, tag: str):
    root = ET.fromstring(xml)
    found = [
        s.text.strip()
        for el in root.iter(tag)
        for s in el.iter("sentence")
        if s.text and s.text.strip()
    ]
    return [s for s in found if s.rstrip(".").upper() != "NA"]


def main():
    manifest = json.loads((HERE / "ami.json").read_text())
    DATA.mkdir(parents=True, exist_ok=True)
    zpath = DATA.parent / "annotations.zip"
    if not zpath.exists():
        print("downloading annotations (23 MB)", file=sys.stderr)
        download(ANNOTATIONS, zpath)
    zf = zipfile.ZipFile(zpath)
    for m in manifest["meetings"]:
        out = DATA / m["id"]
        out.mkdir(exist_ok=True)
        spoken = words(zf, m["id"])
        if not (out / "transcript.json").exists():
            (out / "transcript.json").write_text(json.dumps(utterances(spoken)))
        if not (out / "labels.json").exists():
            xmls = [
                zf.read(n)
                for n in zf.namelist()
                if n.endswith(f"abstractive/{m['id']}.abssumm.xml")
            ]
            # One annotator wrote each meeting up; the abstract is the summary to be compared with.
            labels = {
                k: sentences(xmls[0], k) for k in ("abstract", "actions", "decisions", "problems")
            }
            (out / "labels.json").write_text(json.dumps(labels, indent=1))
        shard = DATA.parent / "hf" / f"ihm-test-{m.get('wer')}.parquet"
        if m.get("wer") and not shard.exists():
            print(f"downloading audio shard {m['wer']} (about 300 MB)", file=sys.stderr)
            shard.parent.mkdir(exist_ok=True)
            download(SHARD.format(n=m["wer"]), shard)
    print(f"ready: {len(manifest['meetings'])} meetings in {DATA}")


if __name__ == "__main__":
    main()
