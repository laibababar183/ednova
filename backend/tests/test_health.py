"""Tests for GET /health (NFR-04, NFR-07)."""

from fastapi.testclient import TestClient

from app.main import create_app
from tests.conftest import make_db, make_settings


def test_health_ok_without_any_keys(client: TestClient) -> None:
    """Keys ke baghair bhi server chalta hai aur saari services 'not configured' dikhti hain."""
    response = client.get("/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["services"] == {
        "auth": False,
        "google": False,
        "pinecone": False,
        "groq": False,
        "whisper": False,
        "turn": False,
    }


def test_health_never_leaks_key_values() -> None:
    """NFR-04: key set ho to sirf True dikhe, uski value response mein kabhi na aaye."""
    secret = "gsk-very-secret-value"
    client = TestClient(create_app(make_settings(groq_api_key=secret, groq_model="some-model"), db=make_db()))
    response = client.get("/health")
    assert response.json()["services"]["groq"] is True
    assert secret not in response.text


def test_health_hides_service_flags_in_production() -> None:
    """Production mein service configuration ki detail public nahi honi chahiye."""
    client = TestClient(create_app(make_settings(app_env="production"), db=make_db()))
    body = client.get("/health").json()
    assert body["status"] == "ok"
    assert "services" not in body
