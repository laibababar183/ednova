"""Tests for correlation IDs and generic error responses (NFR-11, SEC-08)."""

from fastapi.testclient import TestClient

from app.core.errors import CORRELATION_HEADER, resolve_correlation_id
from app.main import create_app
from tests.conftest import make_db, make_settings


def _client_with_failing_route() -> TestClient:
    """Aisi app banata hai jis ka ek route jaan boojh kar exception phenkta hai."""
    app = create_app(make_settings(), db=make_db())

    @app.get("/boom")
    def boom() -> None:
        """Test ke liye internal error paida karta hai."""
        raise RuntimeError("secret internal detail")

    return TestClient(app, raise_server_exceptions=False)


def test_unhandled_error_returns_generic_message() -> None:
    """NFR-11: 500 par generic message aur correlation ID aaye, andar ki detail ya stack trace nahi."""
    response = _client_with_failing_route().get("/boom")
    assert response.status_code == 500
    body = response.json()
    assert body["error"] == "internal_error"
    assert body["correlation_id"] == response.headers[CORRELATION_HEADER]
    assert "secret internal detail" not in response.text
    assert "Traceback" not in response.text


def test_valid_incoming_correlation_id_is_echoed(client: TestClient) -> None:
    """Client ki valid correlation ID response header mein wapas aaye."""
    response = client.get("/health", headers={CORRELATION_HEADER: "abc-123"})
    assert response.headers[CORRELATION_HEADER] == "abc-123"


def test_unsafe_correlation_id_is_replaced() -> None:
    """SEC-08: ajeeb characters wali ID log injection se bachne ke liye nayi ID se badal di jaye."""
    resolved = resolve_correlation_id("bad id\nINJECTED")
    assert "\n" not in resolved
    assert resolved != "bad id\nINJECTED"
    assert len(resolved) == 32
