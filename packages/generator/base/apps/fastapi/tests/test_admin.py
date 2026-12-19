from fastapi.testclient import TestClient

from app import admin
from app.main import app
from app.settings import settings

KEY = "k" * 32


def client() -> TestClient:
    settings.admin_api_key = KEY
    return TestClient(app)


def auth():
    return {"Authorization": f"Bearer {KEY}"}


def test_health_answers():
    assert client().get("/health").json() == {"status": "ok"}


def test_admin_api_is_closed_without_a_key_and_refuses_another():
    settings.admin_api_key = None
    assert TestClient(app).get("/admin/v1/meta").status_code == 404
    assert client().get("/admin/v1/meta", headers={"Authorization": "Bearer no"}).status_code == 401


def test_meta_lists_what_it_serves_and_names_the_app():
    meta = client().get("/admin/v1/meta", headers=auth()).json()
    assert meta["revision"] == 20
    assert "explicit" in meta["features"] and "runs" not in meta["features"]
    assert meta["app"] == {"id": "{{APP_NAME}}"}


def test_logs_keeps_the_last_lines_and_reads_after_one():
    c = client()
    c.get("/hello")
    logs = c.get("/admin/v1/logs", headers=auth()).json()
    assert any(line["message"] == "hello" for line in logs["lines"])
    after = c.get(f"/admin/v1/logs?after={logs['last']}", headers=auth()).json()
    assert all(line["seq"] > logs["last"] for line in after["lines"])
    assert admin.FEATURES[-1] == "explicit"


def test_documents_its_routes_where_the_tool_reads_them():
    document = client().get("/docs-json").json()
    assert "/hello" in document["paths"]
