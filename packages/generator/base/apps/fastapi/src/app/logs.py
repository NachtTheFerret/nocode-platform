"""The log of the app: one JSON line per event on the standard output, as OpenTelemetry and the
other apps of the project write it, and the last lines kept in memory for the admin API."""

import json
import logging
import sys
import threading
from collections import deque
from datetime import UTC, datetime

# The levels of pino, which the tool reads: its numbers and its names.
LEVELS = {"trace": 10, "debug": 20, "info": 30, "warn": 40, "error": 50, "fatal": 60}
_FROM_PYTHON = {
    logging.DEBUG: "debug",
    logging.INFO: "info",
    logging.WARNING: "warn",
    logging.ERROR: "error",
    logging.CRITICAL: "fatal",
}
MAX_LINES = 2000
MAX_BYTES = 1_048_576
MAX_LINE = 8192


def _level_of(record: logging.LogRecord) -> str:
    return _FROM_PYTHON.get(record.levelno, "info")


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        line = {
            "level": LEVELS[_level_of(record)],
            "time": datetime.fromtimestamp(record.created, UTC).isoformat(),
            "msg": record.getMessage(),
        }
        if record.exc_info:
            line["err"] = self.formatException(record.exc_info)
        return json.dumps(line, ensure_ascii=False)


class Kept(logging.Handler):
    """The last lines, numbered from 1: 2,000 lines or 1 MB, whichever comes first."""

    def __init__(self) -> None:
        super().__init__()
        self.lines: deque[dict] = deque()
        self.seq = 0
        self.size = 0
        self.guard = threading.Lock()

    def emit(self, record: logging.LogRecord) -> None:
        text = self.format(record)
        truncated = len(text) > MAX_LINE
        if truncated:
            text = text[:MAX_LINE]
        with self.guard:
            self.seq += 1
            self.lines.append(
                {
                    "seq": self.seq,
                    "time": datetime.fromtimestamp(record.created, UTC).isoformat(),
                    "level": _level_of(record),
                    "message": record.getMessage(),
                    "traceId": None,
                    "runId": None,
                    "text": text,
                    "truncated": truncated,
                }
            )
            self.size += len(text)
            while len(self.lines) > MAX_LINES or self.size > MAX_BYTES:
                self.size -= len(self.lines.popleft()["text"])


kept = Kept()


def setup(level: str) -> None:
    formatter = JsonFormatter()
    out = logging.StreamHandler(sys.stdout)
    out.setFormatter(formatter)
    kept.setFormatter(formatter)
    root = logging.getLogger()
    root.handlers = [out, kept]
    root.setLevel({"warn": "WARNING", "fatal": "CRITICAL", "trace": "DEBUG"}.get(level, level).upper())
    # Uvicorn writes through the root logger, in the same lines.
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        logging.getLogger(name).handlers = []
        logging.getLogger(name).propagate = True
