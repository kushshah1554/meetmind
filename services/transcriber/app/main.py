from fastapi import FastAPI

app = FastAPI(title="MeetMind transcriber")


@app.get("/healthz")
def healthz() -> dict[str, str]:
    return {"status": "ok"}
