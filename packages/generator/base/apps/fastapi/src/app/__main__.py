"""`python -m app`: serves the app on PORT, as the tool and the other apps expect."""

import argparse

import uvicorn

from app.settings import settings

parser = argparse.ArgumentParser()
parser.add_argument("--reload", action="store_true", help="Restart on each change: development")
args = parser.parse_args()

uvicorn.run(
    "app.main:app",
    host="0.0.0.0",
    port=settings.port,
    reload=args.reload,
    log_config=None,
    proxy_headers=True,
)
