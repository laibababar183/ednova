"""Tests for account settings (FR-025, API-15, BRT-01, NFR-04)."""

from urllib.parse import parse_qs, urlparse

from bson import ObjectId
from fastapi.testclient import TestClient
from pymongo.database import Database

from tests.conftest import signup


def connect(client: TestClient, headers: dict) -> None:
    """Fake Google ke saath connect flow chalata hai."""
    url = client.get("/api/google/connect", headers=headers).json()["url"]
    state = parse_qs(urlparse(url).query)["state"][0]
    client.get("/api/google/callback", params={"code": "c", "state": state})


def test_settings_for_new_user(app_client: TestClient) -> None:
    """Naye user ki settings: Google not connected, default preferences, subscription TBD."""
    user = signup(app_client)
    response = app_client.get("/api/settings", headers=user["headers"])
    assert response.status_code == 200
    body = response.json()
    assert body["user"]["email"] == "student1@example.com"
    assert body["google"] == {
        "status": "not_connected",
        "email": None,
        "connected_at": None,
        "courses_fetched_at": None,
    }
    assert body["preferences"] == {"email_notifications": True}
    assert body["subscription"] == {"status": "not_configured"}


def test_settings_show_connection_but_never_tokens(app_client: TestClient, db: Database) -> None:
    """BRT-01 / BR-01: connected status aur email dikhe, lekin koi token ya encrypted token nahi."""
    user = signup(app_client)
    connect(app_client, user["headers"])
    response = app_client.get("/api/settings", headers=user["headers"])
    google = response.json()["google"]
    assert google["status"] == "active"
    assert google["email"] == "student1@example.com"
    connection = db.google_connections.find_one({})
    for secret in ("fake-access", "fake-refresh", connection["access_token_enc"], connection["refresh_token_enc"]):
        assert secret not in response.text


def test_settings_show_reauth_required(app_client: TestClient, db: Database) -> None:
    """Refresh fail ho chuka ho to settings 'reauth_required' dikhayen takay UI dobara connect ka kahe."""
    user = signup(app_client)
    connect(app_client, user["headers"])
    db.google_connections.update_one({"user_id": ObjectId(user["id"])}, {"$set": {"status": "reauth_required"}})
    assert app_client.get("/api/settings", headers=user["headers"]).json()["google"]["status"] == "reauth_required"


def test_preferences_persist_after_save(app_client: TestClient) -> None:
    """FR-025 acceptance: settings save ke baad bhi wahi rahen."""
    user = signup(app_client)
    patch = app_client.patch(
        "/api/settings", json={"preferences": {"email_notifications": False}}, headers=user["headers"]
    )
    assert patch.status_code == 200
    assert patch.json()["preferences"] == {"email_notifications": False}
    reread = app_client.get("/api/settings", headers=user["headers"]).json()
    assert reread["preferences"] == {"email_notifications": False}


def test_empty_update_changes_nothing(app_client: TestClient) -> None:
    """Khali update par kuch na badle."""
    user = signup(app_client)
    response = app_client.patch("/api/settings", json={"preferences": {}}, headers=user["headers"])
    assert response.json()["preferences"] == {"email_notifications": True}


def test_unknown_or_invalid_preferences_are_rejected(app_client: TestClient) -> None:
    """Anjaan field ya ghalat type par 400 (typo chupke se ignore na ho)."""
    user = signup(app_client)
    for payload in (
        {"preferences": {"dark_mode": True}},
        {"preferences": {"email_notifications": "maybe"}},
        {"preferences": {}, "extra": 1},
    ):
        assert app_client.patch("/api/settings", json=payload, headers=user["headers"]).status_code == 400


def test_preferences_are_per_user(app_client: TestClient) -> None:
    """NFR-05: ek user ki settings doosre ko affect na karein."""
    alice = signup(app_client, email="alice@example.com")
    bob = signup(app_client, email="bob@example.com")
    app_client.patch("/api/settings", json={"preferences": {"email_notifications": False}}, headers=alice["headers"])
    assert app_client.get("/api/settings", headers=bob["headers"]).json()["preferences"]["email_notifications"] is True


def test_settings_require_sign_in(app_client: TestClient) -> None:
    """Bina login ke 401."""
    assert app_client.get("/api/settings").status_code == 401
    assert app_client.patch("/api/settings", json={"preferences": {}}).status_code == 401
