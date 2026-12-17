# CPU image. A GPU also needs NVIDIA's CUDA libraries, which are not included.
FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.13.14 /uv /bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock ./
# Add --build-arg GROUPS="--group diarize" for speaker labels.
ARG GROUPS=""
RUN uv sync --frozen --no-dev $GROUPS
COPY app app
# Mount a volume here so the model is downloaded only once.
RUN useradd --system --create-home app && mkdir /models && chown app /models
ENV PATH="/app/.venv/bin:$PATH" HF_HOME=/models
VOLUME /models
USER app
EXPOSE 8000
CMD ["fastapi", "run", "app/main.py", "--host", "0.0.0.0", "--port", "8000"]
