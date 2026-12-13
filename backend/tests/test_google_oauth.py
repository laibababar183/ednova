"""Tests for Google connect, callback, Google sign-in and token refresh (FR-001, FR-002, UC-03, BR-01, IT-01)."""

from datetime import timedelta
from urllib.parse import parse_qs, urlparse

import pytest
from bson import ObjectId
from fastapi.testclient import TestClient
from pymongo.database import Database

from app.core.config import Settings
from app.core.db import utcnow
from app.core.errors import AppError
from app.core.security import TokenCipher, create_signed_token, decode_signed_token, hash_code
from app.integrations.google_client import COURSES_SCOPE, LOGIN_SCOPES, GoogleError
from app.main import create_app
from app.services import google_service, google_tokens
from tests.conftest import signup
from tests.fakes import FakeGoogleClient

FRONTEND = "http://localhost:3000/auth/google"


def query_of(url: str) -> dict[str, str]:
    """URL ke query params ko simple dict mein badalta hai."""
    return {key: values[0] for key, values in parse_qs(urlparse(url).query).items()}


def start_connect(client: TestClient, headers: dict) -> str:
    """Connect shuru karta hai aur consent URL se state nikalta hai."""
    response = client.get("/api/google/connect", headers=headers)
    assert response.status_code == 200, response.text
    return query_of(response.json()["url"])["state"]


def callback(client: TestClient, **params: str):
    """Google callback ko simulate karta hai."""
    return client.get("/api/google/callback", params=params)


def redirect_params(response) -> dict[str, str]:
    """Callback ke 302 redirect se website ke params nikalta hai."""
    assert response.status_code == 302
    location = response.headers["location"]
    assert location.startswith(FRONTEND)
    return query_of(location)


# ---------- Connect Google Classroom (API-03, API-04, UC-03) ----------


def test_connect_requires_sign_in(app_client: TestClient) -> None:
    """UC-03 precondition: bina login ke connect nahi."""
    assert app_client.get("/api/google/connect").status_code == 401


def test_connect_url_asks_classroom_scopes_with_signed_state(app_client: TestClient, settings: Settings) -> None:
    """API-03: URL mein Classroom scope ho aur state mein signed user ID."""
    user = signup(app_client)
    url = app_client.get("/api/google/connect", headers=user["headers"]).json()["url"]
    params = query_of(url)
    assert COURSES_SCOPE in params["scope"].split()
    claims = decode_signed_token(params["state"], google_service.STATE_PURPOSE, settings)
    assert claims["mode"] == "connect"
    assert claims["sub"] == user["id"]


def test_connect_callback_stores_encrypted_connection(app_client: TestClient, db: Database, settings: Settings) -> None:
    """IT-01 / FT-02: callback par connection save ho; tokens sirf encrypted, aur redirect par success."""
    user = signup(app_client)
    state = start_connect(app_client, user["headers"])
    response = callback(app_client, code="auth-code", state=state)

    assert redirect_params(response) == {"status": "connected", "mode": "connect", "courses": "0"}
    connection = db.google_connections.find_one({"user_id": ObjectId(user["id"])})
    assert connection["status"] == "active"
    assert connection["google_email"] == "student1@example.com"
    assert "fake-access" not in connection["access_token_enc"]
    assert "fake-refresh" not in connection["refresh_token_enc"]
    cipher = TokenCipher(settings)
    assert cipher.decrypt(connection["access_token_enc"]).startswith("fake-access")
    assert COURSES_SCOPE in connection["scopes"]


def test_google_tokens_never_reach_the_client(app_client: TestClient) -> None:
    """BRT-01 / BR-01: kisi response ya redirect URL mein Google token na ho."""
    user = signup(app_client)
    state = start_connect(app_client, user["headers"])
    response = callback(app_client, code="auth-code", state=state)
    assert "fake-access" not in response.headers["location"]
    assert "fake-refresh" not in response.headers["location"]
    assert "fake-" not in response.text


def test_denied_consent_saves_nothing(app_client: TestClient, db: Database) -> None:
    """UC-03 3a: user cancel kare to koi connection save na ho aur wajah redirect mein ho."""
    user = signup(app_client)
    state = start_connect(app_client, user["headers"])
    response = callback(app_client, error="access_denied", state=state)
    assert redirect_params(response) == {"error": "denied", "mode": "connect"}
    assert db.google_connections.count_documents({}) == 0


@pytest.mark.parametrize("state", ["", "garbage", "expired"])
def test_invalid_or_expired_state_is_rejected(
    app_client: TestClient, db: Database, settings: Settings, state: str
) -> None:
    """Jaali ya expired state par kuch save na ho."""
    user = signup(app_client)
    if state == "expired":
        state = create_signed_token(
            {"mode": "connect", "sub": user["id"]}, google_service.STATE_PURPOSE, timedelta(seconds=-1), settings
        )
    response = callback(app_client, code="auth-code", state=state)
    assert redirect_params(response) == {"error": "invalid_state"}
    assert db.google_connections.count_documents({}) == 0


def test_state_for_unknown_user_is_rejected(app_client: TestClient, db: Database, settings: Settings) -> None:
    """State kisi aise user ki ho jo mojood nahi to connection na bane."""
    state = create_signed_token(
        {"mode": "connect", "sub": str(ObjectId())}, google_service.STATE_PURPOSE, timedelta(minutes=5), settings
    )
    assert redirect_params(callback(app_client, code="c", state=state)) == {"error": "invalid_state"}
    assert db.google_connections.count_documents({}) == 0


def test_missing_classroom_scope_saves_nothing(
    app_client: TestClient, db: Database, fake_google: FakeGoogleClient
) -> None:
    """User Classroom ki ijazat untick kar de to connection save na ho aur wajah bataye."""
    fake_google.granted_scopes = list(LOGIN_SCOPES)
    user = signup(app_client)
    state = start_connect(app_client, user["headers"])
    assert redirect_params(callback(app_client, code="c", state=state)) == {
        "error": "missing_scopes",
        "mode": "connect",
    }
    assert db.google_connections.count_documents({}) == 0


def test_google_failure_during_exchange_is_reported(
    app_client: TestClient, db: Database, fake_google: FakeGoogleClient
) -> None:
    """FR-003: Google error ho to retry wala error dikhe aur kuch save na ho."""
    fake_google.exchange_error = GoogleError("provider_error", 500)
    user = signup(app_client)
    state = start_connect(app_client, user["headers"])
    assert redirect_params(callback(app_client, code="c", state=state)) == {
        "error": "provider_error",
        "mode": "connect",
    }
    assert db.google_connections.count_documents({}) == 0


def test_reconnect_without_refresh_token_keeps_old_one(
    app_client: TestClient, db: Database, settings: Settings, fake_google: FakeGoogleClient
) -> None:
    """Dobara connect par Google refresh token na de to purana refresh token mehfooz rahe."""
    user = signup(app_client)
    callback(app_client, code="c1", state=start_connect(app_client, user["headers"]))
    first = db.google_connections.find_one({})
    fake_google.return_refresh_token = False
    callback(app_client, code="c2", state=start_connect(app_client, user["headers"]))
    second = db.google_connections.find_one({})
    cipher = TokenCipher(settings)
    assert cipher.decrypt(second["refresh_token_enc"]) == cipher.decrypt(first["refresh_token_enc"])
    assert second["connected_at"] == first["connected_at"]
    assert db.google_connections.count_documents({}) == 1


def test_connect_without_google_keys_is_503(settings: Settings, db: Database) -> None:
    """Google client ID/secret set na hon to 503 (service not configured), crash nahi."""
    client = TestClient(create_app(settings, db=db))
    user = signup(client)
    response = client.get("/api/google/connect", headers=user["headers"])
    assert response.status_code == 503
    assert response.json()["service"] == "google"


# ---------- Google sign-in (UC-01 2a, UC-02) ----------


def google_login(client: TestClient) -> dict[str, str]:
    """Poora Google sign-in chalata hai (start + callback) aur website redirect ke params deta hai."""
    start = client.get("/api/auth/google/start")
    assert start.status_code == 302
    state = query_of(start.headers["location"])["state"]
    return redirect_params(callback(client, code="login-code", state=state))


def test_google_start_asks_only_login_scopes_and_sets_cookie(app_client: TestClient) -> None:
    """Sign-in sirf basic scopes maange (Classroom nahi) aur httpOnly nonce cookie lagaye."""
    response = app_client.get("/api/auth/google/start")
    assert response.status_code == 302
    assert query_of(response.headers["location"])["scope"].split() == LOGIN_SCOPES
    cookie = response.headers["set-cookie"]
    assert google_service.NONCE_COOKIE in cookie
    assert "HttpOnly" in cookie


def test_google_sign_in_creates_account_without_password(app_client: TestClient, db: Database) -> None:
    """UC-01 2a: naya Google user bina EDNOVA password ke bane, aur code se session mile."""
    params = google_login(app_client)
    assert set(params) == {"code"}
    response = app_client.post("/api/auth/google/session", json={"code": params["code"]})
    assert response.status_code == 200
    body = response.json()
    assert body["user"]["auth_provider"] == "google"
    stored = db.users.find_one({"email": "student1@example.com"})
    assert stored["password_hash"] is None
    assert stored["google_sub"] == "google-sub-1"
    assert db.google_connections.count_documents({}) == 0  # login tokens save nahi hote


def test_google_sign_in_links_existing_email_account(app_client: TestClient, db: Database) -> None:
    """Pehle se password wala account ho to Google verified email se usi mein login ho."""
    user = signup(app_client)
    code = google_login(app_client)["code"]
    body = app_client.post("/api/auth/google/session", json={"code": code}).json()
    assert body["user"]["id"] == user["id"]
    assert db.users.count_documents({}) == 1


def test_login_code_works_only_once(app_client: TestClient) -> None:
    """Ek-baar wala code dobara use na ho sake."""
    code = google_login(app_client)["code"]
    assert app_client.post("/api/auth/google/session", json={"code": code}).status_code == 200
    second = app_client.post("/api/auth/google/session", json={"code": code})
    assert second.status_code == 400
    assert second.json()["error"] == "invalid_code"


def test_expired_login_code_is_rejected(app_client: TestClient, db: Database) -> None:
    """2 minute se purana code kaam na kare (TTL index ki deri ke bawajood)."""
    user = signup(app_client)
    db.oauth_login_codes.insert_one(
        {
            "code_hash": hash_code("old-code"),
            "user_id": ObjectId(user["id"]),
            "created_at": utcnow() - timedelta(minutes=5),
        }
    )
    assert app_client.post("/api/auth/google/session", json={"code": "old-code"}).status_code == 400


def test_google_sign_in_without_nonce_cookie_is_rejected(app_client: TestClient, db: Database) -> None:
    """Login CSRF: kisi aur ka callback link kholne par (cookie na ho) login na ho."""
    start = app_client.get("/api/auth/google/start")
    state = query_of(start.headers["location"])["state"]
    app_client.cookies.clear()
    assert redirect_params(callback(app_client, code="c", state=state)) == {"error": "invalid_state"}
    assert db.users.count_documents({}) == 0


def test_google_sign_in_requires_verified_email(
    app_client: TestClient, db: Database, fake_google: FakeGoogleClient
) -> None:
    """Unverified Google email se account na bane."""
    fake_google.profile.email_verified = False
    assert google_login(app_client) == {"error": "email_not_verified", "mode": "login"}
    assert db.users.count_documents({}) == 0


def test_callback_clears_nonce_cookie(app_client: TestClient) -> None:
    """Callback ke baad nonce cookie mita di jaye."""
    start = app_client.get("/api/auth/google/start")
    state = query_of(start.headers["location"])["state"]
    response = callback(app_client, code="c", state=state)
    assert google_service.NONCE_COOKIE in response.headers["set-cookie"]
    assert "Max-Age=0" in response.headers["set-cookie"] or "expires=" in response.headers["set-cookie"].lower()


# ---------- Token refresh (FR-002) ----------


def connected_user(app_client: TestClient) -> ObjectId:
    """Signup + Google connect karke user ka ObjectId deta hai."""
    user = signup(app_client)
    callback(app_client, code="c", state=start_connect(app_client, user["headers"]))
    return ObjectId(user["id"])


def test_valid_token_is_used_without_refresh(
    app_client: TestClient, db: Database, settings: Settings, fake_google: FakeGoogleClient
) -> None:
    """Token abhi valid ho to refresh na ho."""
    user_id = connected_user(app_client)
    token = google_tokens.get_valid_access_token(db, settings, fake_google, user_id)
    assert token.startswith("fake-access")
    assert fake_google.refresh_calls == 0


def test_expired_token_is_refreshed_and_saved_encrypted(
    app_client: TestClient, db: Database, settings: Settings, fake_google: FakeGoogleClient
) -> None:
    """FR-002: expire hone par refresh ho aur naya token encrypted save ho."""
    user_id = connected_user(app_client)
    db.google_connections.update_one({"user_id": user_id}, {"$set": {"expires_at": utcnow() - timedelta(minutes=1)}})
    token = google_tokens.get_valid_access_token(db, settings, fake_google, user_id)
    assert fake_google.refresh_calls == 1
    stored = db.google_connections.find_one({"user_id": user_id})
    assert TokenCipher(settings).decrypt(stored["access_token_enc"]) == token
    assert token not in stored["access_token_enc"]


def test_rejected_refresh_marks_reauth_required(
    app_client: TestClient, db: Database, settings: Settings, fake_google: FakeGoogleClient
) -> None:
    """FR-002: refresh token reject ho to 'reauth_required' aur user ko dobara connect ka kaha jaye."""
    user_id = connected_user(app_client)
    db.google_connections.update_one({"user_id": user_id}, {"$set": {"expires_at": utcnow() - timedelta(minutes=1)}})
    fake_google.refresh_error = GoogleError("invalid_grant", 400)
    with pytest.raises(AppError) as excinfo:
        google_tokens.get_valid_access_token(db, settings, fake_google, user_id)
    assert excinfo.value.error == "google_reauth_required"
    assert db.google_connections.find_one({"user_id": user_id})["status"] == "reauth_required"


def test_google_outage_during_refresh_is_502(
    app_client: TestClient, db: Database, settings: Settings, fake_google: FakeGoogleClient
) -> None:
    """Google band ho to 502 aur connection waisa hi rahe (reauth nahi)."""
    user_id = connected_user(app_client)
    db.google_connections.update_one({"user_id": user_id}, {"$set": {"expires_at": utcnow() - timedelta(minutes=1)}})
    fake_google.refresh_error = GoogleError("provider_error", 503)
    with pytest.raises(AppError) as excinfo:
        google_tokens.get_valid_access_token(db, settings, fake_google, user_id)
    assert excinfo.value.status_code == 502
    assert db.google_connections.find_one({"user_id": user_id})["status"] == "active"


def test_not_connected_user_gets_clear_error(
    app_client: TestClient, db: Database, settings: Settings, fake_google: FakeGoogleClient
) -> None:
    """Google connect na ho to saaf error: pehle connect karein."""
    user = signup(app_client)
    with pytest.raises(AppError) as excinfo:
        google_tokens.get_valid_access_token(db, settings, fake_google, ObjectId(user["id"]))
    assert excinfo.value.error == "google_not_connected"
