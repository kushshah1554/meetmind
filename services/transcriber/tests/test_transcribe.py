import shutil
from pathlib import Path

import pytest
from botocore.exceptions import ClientError
from fastapi.testclient import TestClient

from app import main

SAMPLE = Path(__file__).parent / "data" / "sample.webm"  # 10 s of synthetic speech
PREFIX = f"workspaces/{'a' * 36}/meetings/{'b' * 36}"


class FakeStorage:
    def download_file(self, bucket: str, key: str, path: str) -> None:
        if key != f"{PREFIX}/audio.webm":
            raise ClientError({"Error": {"Code": "404"}}, "HeadObject")
        shutil.copy(SAMPLE, path)


@pytest.fixture(scope="module")
def client():
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("WHISPER_MODEL", "tiny")  # downloaded once, about 75 MB
        for name in ("S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"):
            patch.setenv(name, "unused")
        patch.setattr(main.boto3, "client", lambda *args, **kwargs: FakeStorage())
        with TestClient(main.app) as test_client:
            yield test_client


def test_returns_timed_words_shifted_by_the_offset(client: TestClient) -> None:
    response = client.post(
        "/transcribe",
        json={"storage_key": f"{PREFIX}/audio.webm", "offset_ms": 597_000, "language": "en"},
    )
    assert response.status_code == 200
    segments = response.json()["segments"]
    text = " ".join(s["text"] for s in segments).lower()
    for expected in ("meeting", "budget", "report", "friday"):
        assert expected in text
    words = [w for s in segments for w in s["words"]]
    assert words
    assert all(597_000 <= w["start_ms"] <= w["end_ms"] <= 607_000 for w in words)


@pytest.mark.parametrize(
    ("body", "status"),
    [
        ({"storage_key": f"{PREFIX}/raw"}, 422),  # only the worker's own audio can be read
        ({"storage_key": f"{PREFIX}/../audio.webm"}, 422),
        ({"storage_key": f"{PREFIX}/chunks/9.webm"}, 404),
        ({"storage_key": f"{PREFIX}/audio.webm", "language": "zz"}, 422),
    ],
)
def test_refuses_bad_requests(client: TestClient, body: dict, status: int) -> None:
    assert client.post("/transcribe", json=body).status_code == status


def test_diarize_is_off_unless_a_model_loaded(client: TestClient) -> None:
    body = {"storage_key": f"{PREFIX}/audio.webm"}
    assert client.post("/diarize", json=body).status_code == 503

    main.app.state.diarizer = lambda path: [(0.0, 1.5, "SPEAKER_00"), (1.5, 3.25, "SPEAKER_01")]
    try:
        assert client.post("/diarize", json=body).json()["turns"] == [
            {"start_ms": 0, "end_ms": 1500, "speaker": "SPEAKER_00"},
            {"start_ms": 1500, "end_ms": 3250, "speaker": "SPEAKER_01"},
        ]
        assert client.post("/diarize", json={"storage_key": f"{PREFIX}/raw"}).status_code == 422
    finally:
        main.app.state.diarizer = None


def test_rerank_scores_each_document_and_loads_the_model_once(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    loaded = []

    def fake():
        loaded.append(1)
        return lambda query, documents: [float(query in text) for text in documents]

    monkeypatch.setattr(main, "load_reranker", fake)
    for _ in range(2):
        response = client.post("/rerank", json={"query": "pay", "documents": ["pay it", "no"]})
        assert response.json() == {"scores": [1.0, 0.0]}
    assert loaded == [1]
    too_many = {"query": "q", "documents": ["x"] * 21}
    assert client.post("/rerank", json=too_many).status_code == 422
