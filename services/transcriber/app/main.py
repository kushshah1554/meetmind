import os
import tempfile
import threading
from contextlib import asynccontextmanager
from typing import Annotated

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError
from fastapi import FastAPI, HTTPException, Request
from faster_whisper import WhisperModel
from pydantic import BaseModel, Field

# The service has no login, so it only reads the audio the worker makes, never any other object.
AUDIO_KEY = r"^workspaces/[0-9a-f-]{36}/meetings/[0-9a-f-]{36}/(audio|chunks/[0-9]+)\.webm$"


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
        region_name="us-east-1",
        config=Config(s3={"addressing_style": "path"}),
    )
    app.state.bucket = os.environ["S3_BUCKET"]
    yield


app = FastAPI(title="MeetMind transcriber", lifespan=lifespan)
# One transcription at a time: each already uses every core, and memory is tight.
busy = threading.Lock()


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


@app.get("/healthz")
def healthz() -> dict[str, str]:
    return {"status": "ok"}


# A plain `def`, so FastAPI runs it in a thread and /healthz keeps answering.
@app.post("/transcribe")
def transcribe(body: TranscribeRequest, request: Request) -> Transcript:
    state = request.app.state

    def ms(seconds: float) -> int:
        return body.offset_ms + round(seconds * 1000)

    with tempfile.TemporaryDirectory(prefix="meetmind-transcribe-") as directory:
        path = os.path.join(directory, "audio.webm")
        try:
            state.s3.download_file(state.bucket, body.storage_key, path)
        except ClientError as error:
            if error.response["Error"]["Code"] in ("404", "NoSuchKey"):
                raise HTTPException(404, "No such audio file") from error
            raise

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
