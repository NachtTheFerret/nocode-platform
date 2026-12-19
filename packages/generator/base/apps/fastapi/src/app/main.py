"""The app: its routes, its health, and the admin API the tool reads."""

import logging

from fastapi import FastAPI, Request, Response

from app.admin import make_router
from app.logs import setup
from app.settings import settings

# Its folder in apps/, which the tool knows it by.
APP_ID = "{{APP_NAME}}"

setup(settings.log_level)
log = logging.getLogger(APP_ID)

# Its OpenAPI document where the tool reads the routes of every API, as a NestJS one serves it.
app = FastAPI(title=APP_ID, openapi_url="/docs-json")
app.include_router(make_router(APP_ID))


@app.middleware("http")
async def local_cors(request: Request, call_next):
    """In development only, the console of the tool reads Local from the browser: the admin API
    answers a page of any site, as nothing answers without its key, sent as a header."""
    path = request.url.path
    reads = path.startswith("/admin/v1") or path == "/docs-json"
    if not settings.development or not reads or "origin" not in request.headers:
        return await call_next(request)
    if request.method == "OPTIONS":
        headers = {
            "Access-Control-Allow-Origin": "*",
            "Vary": "Origin",
            "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE",
            "Access-Control-Allow-Headers": "authorization, content-type",
            "Access-Control-Max-Age": "600",
        }
        if request.headers.get("access-control-request-private-network") == "true":
            headers["Access-Control-Allow-Private-Network"] = "true"
        return Response(status_code=204, headers=headers)
    response = await call_next(request)
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Vary"] = "Origin"
    return response


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/hello")
def hello():
    """A route of the app: replace it with your own."""
    log.info("hello")
    return {"message": "Hello from {{APP_NAME}}"}
