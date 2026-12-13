"""Tests for register, login and /me (FR-001, UC-01, UC-02, UT-01, UT-02, FT-01)."""

import logging

import pytest
from fastapi.testclient import TestClient
from pymongo.database import Database

from app.core.security import decode_access_token
from app.main import create_app
from app.services.login_rate_limit import MAX_FAILED_ATTEMPTS
from tests.conftest import make_db, make_settings

PASSWORD = "Str0ng-pass!"


def register(client: TestClient, email: str = "student1@example.com", password: str = PASSWORD, name: str = "Ali"):
    """Test helper: register endpoint ko call karta hai."""
    return client.post("/api/auth/register", json={"name": name, "email": email, "password": password})


def login(client: TestClient, email: str = "student1@example.com", password: str = PASSWORD):
    """Test helper: login endpoint ko call karta hai."""
    return client.post("/api/auth/login", json={"email": email, "password": password})


def test_register_creates_account_and_session(app_client: TestClient, db: Database, settings) -> None:
    """FT-01 / UT-01: valid email se account bane aur seedha session mile."""
    response = register(app_client)
    assert response.status_code == 201
    body = response.json()
    assert body["token_type"] == "bearer"
    assert body["user"]["email"] == "student1@example.com"
    assert body["user"]["auth_provider"] == "password"
    assert decode_access_token(body["access_token"], settings) == body["user"]["id"]

    stored = db.users.find_one({"email": "student1@example.com"})
    assert stored["password_hash"] != PASSWORD
    assert stored["status"] == "active"
    assert stored["preferences"] == {"email_notifications": True}


def test_register_response_never_contains_password_or_hash(app_client: TestClient, db: Database) -> None:
    """NFR-04: response mein password ya uska hash na ho."""
    response = register(app_client)
    stored_hash = db.users.find_one({})["password_hash"]
    assert PASSWORD not in response.text
    assert stored_hash not in response.text
    assert "password" not in response.json()["user"]


def test_register_lowercases_email(app_client: TestClient) -> None:
    """Email case se farq na pare: Student1@... aur student1@... ek hi account."""
    assert register(app_client, email="Student1@Example.COM").json()["user"]["email"] == "student1@example.com"
    assert register(app_client, email="student1@example.com").status_code == 409


def test_register_duplicate_email_is_409(app_client: TestClient) -> None:
    """UC-01: registered email par 409 aur sign in ka mashwara."""
    register(app_client)
    response = register(app_client)
    assert response.status_code == 409
    assert response.json()["error"] == "email_taken"
    assert "sign in" in response.json()["message"].lower()


@pytest.mark.parametrize(
    ("payload", "bad_field"),
    [
        ({"name": "Ali", "email": "student.example.com", "password": PASSWORD}, "email"),  # UT-02
        ({"name": "Ali", "email": "student1@example.com", "password": "short"}, "password"),
        ({"name": "   ", "email": "student1@example.com", "password": PASSWORD}, "name"),
        ({"name": "Ali", "email": "student1@example.com", "password": "a" * 73}, "password"),
        ({"email": "student1@example.com", "password": PASSWORD}, "name"),
    ],
)
def test_register_rejects_invalid_fields_with_400(app_client: TestClient, payload: dict, bad_field: str) -> None:
    """UT-02: ghalat field par 400 aur field ka naam; bheja hua input wapas na dikhe."""
    response = app_client.post("/api/auth/register", json=payload)
    assert response.status_code == 400
    body = response.json()
    assert body["error"] == "validation_error"
    assert bad_field in [f["field"] for f in body["fields"]]
    assert payload["password"] not in response.text


def test_login_success(app_client: TestClient) -> None:
    """UC-02: sahi email/password par session mile."""
    register(app_client)
    response = login(app_client, email="STUDENT1@example.com")
    assert response.status_code == 200
    assert response.json()["user"]["email"] == "student1@example.com"


@pytest.mark.parametrize(
    ("email", "password"),
    [("student1@example.com", "wrong-password"), ("nobody@example.com", PASSWORD)],
)
def test_login_failure_is_generic_401(app_client: TestClient, email: str, password: str) -> None:
    """UC-02: ghalat password aur na-registered email dono par ek hi generic message."""
    register(app_client)
    response = login(app_client, email=email, password=password)
    assert response.status_code == 401
    assert response.json()["error"] == "invalid_credentials"
    assert response.json()["message"] == "Incorrect email or password."


def test_repeated_failures_are_rate_limited(app_client: TestClient) -> None:
    """UC-02: 5 ghalat koshishon ke baad sahi password par bhi 429."""
    register(app_client)
    for _ in range(MAX_FAILED_ATTEMPTS):
        assert login(app_client, password="wrong-password").status_code == 401
    response = login(app_client)
    assert response.status_code == 429
    assert response.json()["error"] == "too_many_attempts"


def test_successful_login_resets_failure_count(app_client: TestClient, db: Database) -> None:
    """Kamyab login ke baad purani ghalat koshishein mit jayein."""
    register(app_client)
    for _ in range(MAX_FAILED_ATTEMPTS - 1):
        login(app_client, password="wrong-password")
    assert login(app_client).status_code == 200
    assert db.login_attempts.count_documents({}) == 0


def test_google_only_account_cannot_login_with_password(app_client: TestClient, db: Database) -> None:
    """UC-01 2a: Google se bana account (bina password) password se login na ho."""
    db.users.insert_one(
        {"name": "G", "email": "g@example.com", "password_hash": None, "auth_provider": "google", "status": "active"}
    )
    assert login(app_client, email="g@example.com", password="anything").status_code == 401


def test_me_returns_current_user(app_client: TestClient) -> None:
    """/me sahi token par user ki info de, bina hash ke."""
    token = register(app_client).json()["access_token"]
    response = app_client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200
    assert response.json()["email"] == "student1@example.com"
    assert "password_hash" not in response.json()


def test_me_without_token_is_401(app_client: TestClient) -> None:
    """Bina login ke /me par 401."""
    assert app_client.get("/api/auth/me").status_code == 401


def test_passwords_never_appear_in_logs(app_client: TestClient, caplog: pytest.LogCaptureFixture) -> None:
    """FR-001 acceptance: password kabhi log mein na aaye."""
    with caplog.at_level(logging.DEBUG):
        register(app_client)
        login(app_client, password="wrong-password-xyz")
        login(app_client)
    assert PASSWORD not in caplog.text
    assert "wrong-password-xyz" not in caplog.text


def test_auth_without_jwt_secret_is_503() -> None:
    """JWT_SECRET set na ho to register 503 de (service not configured), crash nahi."""
    client = TestClient(create_app(make_settings(), db=make_db()))
    response = register(client)
    assert response.status_code == 503
    assert response.json()["service"] == "auth"
