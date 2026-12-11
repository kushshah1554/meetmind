"""Generate docs/architecture.svg and docs/data-model.svg. Run: python3 docs/make_diagrams.py docs"""
import sys
from html import escape

OUT = sys.argv[1]
FONT = "font-family='Inter,Segoe UI,Helvetica,Arial,sans-serif'"
INK, MUTED, LINE = "#1f2937", "#6b7280", "#94a3b8"


def svg(w, h, body):
    return (f"<svg xmlns='http://www.w3.org/2000/svg' width='{w}' height='{h}' viewBox='0 0 {w} {h}' {FONT}>"
            "<defs><marker id='a' viewBox='0 0 10 10' refX='9' refY='5' markerWidth='7' markerHeight='7' orient='auto-start-reverse'>"
            f"<path d='M0,0 L10,5 L0,10 z' fill='{LINE}'/></marker></defs>"
            f"<rect width='{w}' height='{h}' fill='#ffffff'/>{body}</svg>")


def text(x, y, s, size=13, color=INK, weight=400, anchor="start"):
    return f"<text x='{x}' y='{y}' font-size='{size}' fill='{color}' font-weight='{weight}' text-anchor='{anchor}'>{escape(s)}</text>"


def path(d, dashed=False):
    dash = " stroke-dasharray='5 4'" if dashed else ""
    return f"<path d='{d}' fill='none' stroke='{LINE}' stroke-width='1.6'{dash} marker-end='url(#a)'/>"


# ---------------- architecture ----------------
def architecture():
    W, H, BW, BH = 1180, 640, 250, 112
    nodes = {  # key: (x, y, title, lines, fill, stroke)
        "web":    (40, 60,  "Next.js web app",        ["Upload, transcripts, search", "Live progress via SSE", "Vercel Hobby"], "#eef2ff", "#6366f1"),
        "api":    (40, 300, "Fastify API (Node)",     ["Auth, presigned URLs", "Hybrid search, RAG answers", "Enqueues jobs, streams SSE"], "#eef2ff", "#6366f1"),
        "s3":     (465, 60, "Object storage (S3 API)", ["SeaweedFS dev / R2 prod", "Raw upload, 16 kHz audio", "Audio chunks"], "#fef9c3", "#ca8a04"),
        "redis":  (465, 300, "Redis + BullMQ",        ["Queues: media, transcribe,", "analyze, embed", "Retries, backoff, progress"], "#fef9c3", "#ca8a04"),
        "pg":     (40, 500, "PostgreSQL + pgvector",  ["Meetings, segments, results", "tsvector (GIN) + HNSW index"], "#fef9c3", "#ca8a04"),
        "worker": (890, 300, "Node worker",           ["Runs each pipeline stage", "ffmpeg convert + chunk", "Idempotent, resumable"], "#ecfdf5", "#10b981"),
        "py":     (890, 60, "Python transcriber",     ["FastAPI, stateless", "faster-whisper / Groq", "pyannote speakers"], "#ecfdf5", "#10b981"),
        "llm":    (890, 500, "LLM + embeddings",      ["Ollama local; Groq/Gemini", "nomic-embed-text (768d)"], "#fdf2f8", "#db2777"),
    }
    b = [text(W / 2, 32, "MeetMind architecture: uploads skip the API, workers do the slow work", 18, weight=700, anchor="middle")]
    for x, y, t, lines, fill, stroke in nodes.values():
        h = BH if len(lines) == 3 else 92
        b.append(f"<rect x='{x}' y='{y}' width='{BW}' height='{h}' rx='10' fill='{fill}' stroke='{stroke}' stroke-width='1.5'/>")
        b.append(text(x + 14, y + 26, t, 15, weight=700))
        b += [text(x + 14, y + 50 + i * 20, s, 12.5, MUTED) for i, s in enumerate(lines)]

    def label(x, y, s):
        return (f"<rect x='{x - 4}' y='{y - 14}' width='{len(s) * 6.6 + 8}' height='19' rx='4' fill='#fff'/>"
                + text(x, y, s, 12, "#334155", 600))

    edges = [  # (path d, label, label x, label y, dashed)
        ("M290,100 L463,100", "1 · upload (presigned)", 300, 92, False),
        ("M165,172 L165,298", "REST + SSE", 172, 240, False),
        ("M290,356 L463,356", "2 · enqueue job", 318, 348, False),
        ("M165,412 L165,498", "read / write", 172, 460, False),
        ("M715,356 L888,356", "3 · pick up job", 742, 348, False),
        ("M715,100 L800,100 L800,330 L888,330", "read audio", 735, 92, False),
        ("M1015,298 L1015,174", "4 · transcribe chunks", 1022, 240, False),
        ("M1015,412 L1015,498", "5 · summarize, embed", 1022, 460, False),
        ("M940,412 V470 H330 V540 H292", "5 · save results", 560, 462, False),
        ("M290,580 L888,580", "search + Q&A call LLM", 480, 572, True),
    ]
    for d, s, lx, ly, dashed in edges:
        b.append(path(d, dashed))
        b.append(label(lx, ly, s))
    b.append(text(W / 2, H - 14, "API never touches audio bytes or waits for AI work. Node owns every job and DB write; the Python service is stateless.", 12.5, MUTED, anchor="middle"))
    return svg(W, H, "".join(b))


# ---------------- data model ----------------
TABLES = {  # name: (col, y, [(column, note)]) ; note: PK / FK / ""
    "users":               (0, 70,  [("id", "PK"), ("email", "unique"), ("name", ""), ("created_at", "")]),
    "memberships":         (0, 215, [("user_id", "FK"), ("workspace_id", "FK"), ("role", "owner|member|viewer")]),
    "workspaces":          (0, 340, [("id", "PK"), ("name", ""), ("created_at", "")]),
    "qa_threads":          (0, 470, [("id", "PK"), ("workspace_id", "FK"), ("user_id", "FK"), ("meeting_id", "FK, null = all")]),
    "qa_messages":         (0, 615, [("id", "PK"), ("thread_id", "FK"), ("role", ""), ("content", ""), ("citations", "jsonb")]),
    "meetings":            (1, 70,  [("id", "PK"), ("workspace_id", "FK"), ("created_by", "FK users"), ("title", ""), ("status", "enum"), ("duration_ms", ""), ("recorded_at", "")]),
    "media_files":         (1, 290, [("id", "PK"), ("meeting_id", "FK"), ("kind", "raw|audio|chunk"), ("storage_key", ""), ("mime, size", ""), ("checksum", ""), ("offset_ms", "chunks")]),
    "processing_jobs":     (1, 510, [("id", "PK"), ("meeting_id", "FK"), ("stage", ""), ("status", ""), ("attempts", ""), ("error", "")]),
    "llm_calls":           (1, 710, [("id", "PK"), ("meeting_id", "FK"), ("provider, model", ""), ("prompt_version", ""), ("tokens, latency_ms", "")]),
    "speakers":            (2, 70,  [("id", "PK"), ("meeting_id", "FK"), ("label", "SPEAKER_00"), ("display_name", "\"Priya\"")]),
    "transcript_segments": (2, 215, [("id", "PK"), ("meeting_id", "FK"), ("speaker_id", "FK"), ("start_ms, end_ms", ""), ("text", ""), ("confidence", ""), ("tsv", "tsvector, GIN")]),
    "retrieval_chunks":    (2, 435, [("id", "PK"), ("meeting_id", "FK"), ("text", ""), ("embedding", "vector(768), HNSW"), ("start_ms, end_ms", ""), ("tsv", "tsvector, GIN")]),
    "summaries":           (3, 70,  [("id", "PK"), ("meeting_id", "FK"), ("content", ""), ("llm_call_id", "FK")]),
    "action_items":        (3, 215, [("id", "PK"), ("meeting_id", "FK"), ("task", ""), ("owner_speaker_id", "FK, null"), ("due_date", "null"), ("priority, status", ""), ("source_ms", ""), ("evidence_quote", ""), ("verified", "grounding")]),
    "decisions":           (3, 495, [("id", "PK"), ("meeting_id", "FK"), ("kind", "decision|open_q"), ("text", ""), ("source_ms", ""), ("evidence_quote", ""), ("verified", "grounding")]),
}
COLX, TW, ROW, HEAD = [40, 340, 640, 940], 260, 20, 30
GROUPS = {"#e0e7ff": {"users", "memberships", "workspaces"}, "#fce7f3": {"qa_threads", "qa_messages"},
          "#fef3c7": {"meetings", "media_files", "processing_jobs", "llm_calls"},
          "#dcfce7": {"speakers", "transcript_segments", "retrieval_chunks"},
          "#e0f2fe": {"summaries", "action_items", "decisions"}}


def box(name):
    col, y, cols = TABLES[name]
    return COLX[col], y, TW, HEAD + ROW * len(cols) + 8


def data_model():
    W, H = 1240, 960
    b = [text(W / 2, 34, "MeetMind data model (PostgreSQL + pgvector)", 18, weight=700, anchor="middle")]
    for name, (_, _, cols) in TABLES.items():
        x, y, w, h = box(name)
        fill = next(c for c, s in GROUPS.items() if name in s)
        b.append(f"<rect x='{x}' y='{y}' width='{w}' height='{h}' rx='8' fill='#fff' stroke='#64748b' stroke-width='1.2'/>")
        b.append(f"<path d='M{x},{y + HEAD} V{y + 8} a8,8 0 0 1 8,-8 H{x + w - 8} a8,8 0 0 1 8,8 V{y + HEAD} z' fill='{fill}' stroke='#64748b' stroke-width='1.2'/>")
        b.append(text(x + 12, y + 20, name, 14, weight=700))
        for i, (c, note) in enumerate(cols):
            cy = y + HEAD + 18 + i * ROW
            key = note.startswith(("PK", "FK"))
            b.append(text(x + 12, cy, c, 12.5, INK, 600 if note == "PK" else 400))
            if note:
                b.append(text(x + w - 12, cy, note, 11, "#2563eb" if key else MUTED, anchor="end"))

    def right(n, frac=0.5):
        x, y, w, h = box(n); return x + w, y + h * frac

    def left(n, frac=0.5):
        x, y, w, h = box(n); return x, y + h * frac

    def bottom(n):
        x, y, w, h = box(n); return x + w / 2, y + h

    def top(n):
        x, y, w, h = box(n); return x + w / 2, y

    # col 0 chain: users -> memberships <- workspaces ; workspaces -> qa_threads -> qa_messages
    for a, c in [("users", "memberships"), ("workspaces", "qa_threads"), ("qa_threads", "qa_messages")]:
        (x1, y1), (x2, y2) = bottom(a), top(c); b.append(path(f"M{x1},{y1} L{x2},{y2 - 2}"))
    (x1, y1), (x2, y2) = top("workspaces"), bottom("memberships"); b.append(path(f"M{x1},{y1} L{x2},{y2 + 2}"))
    # workspaces -> meetings
    (x1, y1), (x2, y2) = right("workspaces"), left("meetings", 0.3)
    b.append(path(f"M{x1},{y1} H{x1 + 20} V{y2} H{x2 - 2}"))
    # meetings -> col1 children via bus on meetings' left side
    mx, my = left("meetings", 0.85)
    for n in ["media_files", "processing_jobs", "llm_calls"]:
        x2, y2 = left(n, 0.25); b.append(path(f"M{mx},{my} H{mx - 15} V{y2} H{x2 - 2}"))
    # meetings -> col2/col3 via bus between col1 and col2, and top rail to col3
    rx, ry = right("meetings", 0.25)
    for n in ["speakers", "transcript_segments", "retrieval_chunks"]:
        x2, y2 = left(n, 0.2); b.append(path(f"M{rx},{ry} H{rx + 20} V{y2} H{x2 - 2}"))
    for n in ["summaries", "action_items", "decisions"]:
        x2, y2 = left(n, 0.2); b.append(path(f"M{rx},{ry} H{rx + 20} V58 H{COLX[3] - 20} V{y2} H{x2 - 2}"))
    # speakers -> transcript_segments ; speakers -> action_items (owner)
    (x1, y1), (x2, y2) = bottom("speakers"), top("transcript_segments"); b.append(path(f"M{x1},{y1} L{x2},{y2 - 2}"))
    (x1, y1), (x2, y2) = right("speakers", 0.6), left("action_items", 0.5)
    b.append(path(f"M{x1},{y1} H{COLX[3] - 30} V{y2} H{x2 - 2}", dashed=True))
    # llm_calls -> summaries
    (x1, y1) = right("llm_calls", 0.6); (x2, y2) = right("summaries", 0.85)
    b.append(path(f"M{x1},{y1} H{COLX[3] + TW + 25} V{y2} H{x2 + 2}", dashed=True))
    # qa_messages cite segments (logical, via citations jsonb)
    (x1, y1) = right("qa_messages", 0.85); (x2, y2) = bottom("retrieval_chunks")
    (x1, y1) = bottom("qa_messages")
    b.append(path(f"M{x1},{y1} V870 H{x2} V{y2 + 2}", dashed=True))

    notes = ["Arrows point parent → child (one-to-many). Dashed = optional / logical link.",
             "Every team-owned row carries workspace_id (shown only where it is the main link); all queries go through forWorkspace().",
             "Transcript is stored as timestamped segments, never one big text column: that is what makes citations and audio seeking work."]
    b += [text(40, H - 54 + i * 18, s, 12.5, MUTED) for i, s in enumerate(notes)]
    return svg(W, H, "".join(b))


open(f"{OUT}/architecture.svg", "w").write(architecture())
open(f"{OUT}/data-model.svg", "w").write(data_model())
print("ok")
