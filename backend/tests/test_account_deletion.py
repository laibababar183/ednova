"""Tests for disconnect Google, delete data and delete account (FR-004, UC-14, UC-15, BR-03, BRT-03, FT-11)."""

from datetime import timedelta
from urllib.parse import parse_qs, urlparse

import pytest
from bson import ObjectId
from fastapi.testclient import TestClient
from pymongo.database import Database

from app.core.config import Settings
from app.core.db import utcnow
from app.core.security import TokenCipher
from app.integrations.google_client import GoogleError
from app.main import create_app
from app.services import account_deletion
from app.services.account_deletion import DeletionContext, DeletionStep
from tests.conftest import signup
from tests.fakes import FakeGoogleClient


def connect(client: TestClient, headers: dict) -> None:
    """Fake Google ke saath connect karta hai (ek course ke saath)."""
    url = client.get("/api/google/connect", headers=headers).json()["url"]
    state = parse_qs(urlparse(url).query)["state"][0]
    client.get("/api/google/callback", params={"code": "c", "state": state})


def act(client: TestClient, headers: dict, action: str, confirm: str | None = None):
    """API-16 ko call karta hai; confirm na diya ho to action hi confirm mana jata hai."""
    body = {"action": action, "confirm": action if confirm is None else confirm}
    return client.request("DELETE", "/api/account/data", json=body, headers=headers)


@pytest.fixture
def connected(app_client: TestClient, fake_google: FakeGoogleClient) -> dict:
    """Google connected user jis ka ek course hai."""
    fake_google.courses = [{"id": "gcr-301", "name": "SE-301 Software Architecture"}]
    user = signup(app_client)
    connect(app_client, user["headers"])
    return user


def test_requires_sign_in(app_client: TestClient) -> None:
    """Bina login ke 401."""
    assert app_client.request("DELETE", "/api/account/data", json={"action": "delete_data"}).status_code == 401


@pytest.mark.parametrize("action", ["disconnect_google", "delete_data", "delete_account"])
@pytest.mark.parametrize("confirm", ["", "yes", "delete_everything"])
def test_without_matching_confirmation_nothing_is_deleted(
    app_client: TestClient, db: Database, connected: dict, action: str, confirm: str
) -> None:
    """BRT-03 / BR-03: confirmation na ho ya ghalat ho to 400 aur kuch bhi na mite."""
    response = act(app_client, connected["headers"], action, confirm=confirm)
    assert response.status_code == 400
    assert response.json()["error"] == "confirmation_required"
    assert db.users.count_documents({}) == 1
    assert db.google_connections.count_documents({}) == 1
    assert db.courses.count_documents({}) == 1


def test_unknown_action_is_rejected(app_client: TestClient, connected: dict) -> None:
    """Anjaan action par 400."""
    assert act(app_client, connected["headers"], "delete_universe").status_code == 400


def test_disconnect_revokes_and_deletes_tokens_but_keeps_account(
    app_client: TestClient, db: Database, settings: Settings, fake_google: FakeGoogleClient, connected: dict
) -> None:
    """UC-14: Google par revoke, stored tokens delete, account aur courses baqi, settings 'not_connected'."""
    stored_refresh = TokenCipher(settings).decrypt(db.google_connections.find_one({})["refresh_token_enc"])
    response = act(app_client, connected["headers"], "disconnect_google")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "completed"
    assert body["google_revoked"] is True
    assert body["deleted"] == ["google_connection"]
    assert fake_google.revoked == [stored_refresh]
    assert db.google_connections.count_documents({}) == 0
    assert db.courses.count_documents({}) == 1
    settings_view = app_client.get("/api/settings", headers=connected["headers"]).json()
    assert settings_view["google"]["status"] == "not_connected"
    assert app_client.get("/api/auth/me", headers=connected["headers"]).status_code == 200


def test_disconnect_when_google_revoke_fails_still_deletes_tokens(
    app_client: TestClient, db: Database, fake_google: FakeGoogleClient, connected: dict
) -> None:
    """UC-14 exceptions: Google revoke fail ho to bhi tokens mitein aur user ko Google settings ka link mile."""
    fake_google.revoke_error = GoogleError("provider_error", 503)
    body = act(app_client, connected["headers"], "disconnect_google").json()
    assert body["google_revoked"] is False
    assert "myaccount.google.com/permissions" in body["message"]
    assert db.google_connections.count_documents({}) == 0


def test_disconnect_when_not_connected_is_harmless(app_client: TestClient) -> None:
    """Google connect na ho to bhi disconnect kamyab (kuch karne ko nahi)."""
    user = signup(app_client)
    body = act(app_client, user["headers"], "disconnect_google").json()
    assert body["status"] == "completed"
    assert body["google_revoked"] is None
    assert body["deleted"] == []


def test_delete_data_keeps_account_and_other_users(
    app_client: TestClient, db: Database, fake_google: FakeGoogleClient, connected: dict
) -> None:
    """FT-11 / UC-15: user ka saara data mite, account active rahe, doosre user ka data salamat."""
    other = signup(app_client, email="bob@example.com")
    connect(app_client, other["headers"])

    response = act(app_client, connected["headers"], "delete_data")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "completed"
    assert set(body["deleted"]) >= {"google_connection", "courses", "sign_in_records"}

    me = ObjectId(connected["id"])
    assert db.courses.count_documents({"user_id": me}) == 0
    assert db.google_connections.count_documents({"user_id": me}) == 0
    assert app_client.get("/api/auth/me", headers=connected["headers"]).status_code == 200
    bob = ObjectId(other["id"])
    assert db.courses.count_documents({"user_id": bob}) == 1
    assert db.google_connections.count_documents({"user_id": bob}) == 1


def test_delete_account_removes_user_and_ends_session(app_client: TestClient, db: Database, connected: dict) -> None:
    """UC-15: account delete ho, purana session token kaam na kare, aur wahi email dobara register ho sake."""
    response = act(app_client, connected["headers"], "delete_account")
    assert response.status_code == 200
    assert "account" in response.json()["deleted"]
    assert db.users.count_documents({}) == 0
    assert db.courses.count_documents({}) == 0
    assert app_client.get("/api/auth/me", headers=connected["headers"]).status_code == 401
    assert signup(app_client)["id"] != connected["id"]


def test_delete_account_clears_sign_in_records(app_client: TestClient, db: Database) -> None:
    """Ghalat login koshishon aur ek-baar wale codes ke records bhi mitein."""
    user = signup(app_client)
    user_id = ObjectId(user["id"])
    app_client.post("/api/auth/login", json={"email": "student1@example.com", "password": "wrong-password"})
    db.oauth_login_codes.insert_one({"code_hash": "h", "user_id": user_id, "created_at": utcnow()})
    act(app_client, user["headers"], "delete_account")
    assert db.login_attempts.count_documents({}) == 0
    assert db.oauth_login_codes.count_documents({}) == 0


def test_partial_failure_is_reported_queued_and_locks_account(
    app_client: TestClient, db: Database, connected: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    """UC-15 exceptions / SEC-09: ek step fail ho to 207, retry queue mein record, account login ke liye band."""

    def broken(ctx: DeletionContext) -> None:
        """Hamesha fail hone wala test step."""
        raise RuntimeError("vector store down")

    steps = [*account_deletion.DATA_STEPS, DeletionStep("course_vectors", broken)]
    monkeypatch.setattr(account_deletion, "DATA_STEPS", steps)

    response = act(app_client, connected["headers"], "delete_account")
    assert response.status_code == 207
    body = response.json()
    assert body["status"] == "partial"
    assert body["failed"] == ["course_vectors"]
    assert "courses" in body["deleted"]
    assert "vector store down" not in response.text

    job = db.deletion_jobs.find_one({})
    assert job["failed_steps"] == ["course_vectors"]
    assert job["status"] == "pending_retry"
    assert db.users.find_one({})["status"] == "deletion_pending"
    assert app_client.get("/api/auth/me", headers=connected["headers"]).status_code == 401


def test_register_data_step_adds_cleanup(monkeypatch: pytest.MonkeyPatch) -> None:
    """Baad ke modules register_data_step se apna cleanup jod saken."""
    monkeypatch.setattr(account_deletion, "DATA_STEPS", list(account_deletion.DATA_STEPS))
    account_deletion.register_data_step(DeletionStep("example_module_step", lambda ctx: None))
    assert account_deletion.DATA_STEPS[-1].name == "example_module_step"


def test_delete_account_works_without_google_keys(settings: Settings, db: Database) -> None:
    """Google keys set na hon tab bhi account delete ho (revoke na ho sake to bhi tokens mitein)."""
    client = TestClient(create_app(settings, db=db))
    user = signup(client)
    cipher = TokenCipher(settings)
    db.google_connections.insert_one(
        {
            "user_id": ObjectId(user["id"]),
            "access_token_enc": cipher.encrypt("a"),
            "refresh_token_enc": cipher.encrypt("r"),
            "expires_at": utcnow() + timedelta(hours=1),
            "status": "active",
        }
    )
    response = act(client, user["headers"], "delete_account")
    assert response.status_code == 200
    assert response.json()["google_revoked"] is False
    assert db.users.count_documents({}) == 0
    assert db.google_connections.count_documents({}) == 0
