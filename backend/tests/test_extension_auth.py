"""M-07 step 1: website -> extension sign-in handoff (FR-027, UC-02 1a, FT-12, BR-01, BRT-01, CON-03, TBD-09)."""

from datetime import timedelta

import pytest
from bson import ObjectId
from fastapi.testclient import TestClient
from pymongo.database import Database

from app.core.db import utcnow
from app.core.security import hash_code
from app.main import create_app
from tests.conftest import configured_settings, signup


def new_code(client: TestClient, headers: dict) -> str:
    """Website ki taraf se extension code mangta hai."""
    response = client.post("/api/auth/extension-code", headers=headers)
    assert response.status_code == 201, response.text
    return response.json()["code"]


def exchange(client: TestClient, code: str):
    """Extension ki taraf se code ko session se badalta hai (bina login header ke)."""
    return client.post("/api/auth/extension-token", json={"code": code})


def test_signed_in_user_gets_a_one_time_code_stored_only_as_hash(app_client: TestClient, db: Database) -> None:
    """Code 2 minute ka; DB mein sirf hash, asal code nahi."""
    user = signup(app_client)
    response = app_client.post("/api/auth/extension-code", headers=user["headers"])
    assert response.status_code == 201
    body = response.json()
    assert body["expires_in"] == 120 and len(body["code"]) >= 40
    record = db.extension_login_codes.find_one({})
    assert record["user_id"] == ObjectId(user["id"]) and record["code_hash"] == hash_code(body["code"])
    assert body["code"] not in str(record)


def test_code_gives_extension_its_own_session_without_google_tokens(app_client: TestClient, db: Database) -> None:
    """Extension ko apna EDNOVA JWT milta hai, usi user ka; response mein sirf session fields (BR-01, BRT-01)."""
    user = signup(app_client)
    db.google_connections.insert_one(
        {"user_id": ObjectId(user["id"]), "access_token_enc": "enc-google-access", "refresh_token_enc": "enc-refresh"}
    )
    response = exchange(app_client, new_code(app_client, user["headers"]))
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"access_token", "token_type", "expires_in", "user"}
    assert body["expires_in"] == 60 * 60 and body["user"]["id"] == user["id"]
    assert "enc-google" not in response.text and "refresh" not in response.text
    me = app_client.get("/api/auth/me", headers={"Authorization": f"Bearer {body['access_token']}"})
    assert me.status_code == 200 and me.json()["id"] == user["id"]


def test_code_works_only_once(app_client: TestClient, db: Database) -> None:
    """Ek-baar wala code dobara kaam nahi karta."""
    code = new_code(app_client, signup(app_client)["headers"])
    assert exchange(app_client, code).status_code == 200
    second = exchange(app_client, code)
    assert second.status_code == 400 and second.json()["error"] == "invalid_code"
    assert db.extension_login_codes.count_documents({}) == 0


def test_expired_code_is_rejected(app_client: TestClient, db: Database) -> None:
    """2 minute se purana code kaam nahi karta (TTL index ki deri ke bawajood)."""
    user = signup(app_client)
    db.extension_login_codes.insert_one(
        {
            "code_hash": hash_code("old-code"),
            "user_id": ObjectId(user["id"]),
            "created_at": utcnow() - timedelta(minutes=3),
        }
    )
    response = exchange(app_client, "old-code")
    assert response.status_code == 400 and response.json()["error"] == "invalid_code"


def test_code_requires_website_sign_in(app_client: TestClient, db: Database) -> None:
    """FR-027: bina website session ke code nahi milta (401)."""
    assert app_client.post("/api/auth/extension-code").status_code == 401
    bad = {"Authorization": "Bearer not-a-token"}
    assert app_client.post("/api/auth/extension-code", headers=bad).status_code == 401
    assert db.extension_login_codes.count_documents({}) == 0


def test_codes_do_not_cross_with_google_sign_in_codes(app_client: TestClient, db: Database) -> None:
    """Google sign-in ka code extension mein, aur extension ka code website ke Google flow mein nahi chalta."""
    user = signup(app_client)
    db.oauth_login_codes.insert_one(
        {"code_hash": hash_code("google-code"), "user_id": ObjectId(user["id"]), "created_at": utcnow()}
    )
    assert exchange(app_client, "google-code").status_code == 400
    ext = new_code(app_client, user["headers"])
    assert app_client.post("/api/auth/google/session", json={"code": ext}).status_code == 400


def test_unknown_code_and_inactive_user_are_rejected(app_client: TestClient, db: Database) -> None:
    """Na-maloom code, aur band (deleting) account ka code: 400 invalid_code."""
    assert exchange(app_client, "never-issued").status_code == 400
    user = signup(app_client)
    code = new_code(app_client, user["headers"])
    db.users.update_one({"_id": ObjectId(user["id"])}, {"$set": {"status": "deleting"}})
    response = exchange(app_client, code)
    assert response.status_code == 400 and response.json()["error"] == "invalid_code"


@pytest.mark.parametrize("body", [{}, {"code": ""}, {"code": "x" * 201}])
def test_bad_exchange_input_is_400_without_echo(app_client: TestClient, body: dict) -> None:
    """Ghalat input 400; response input wapas nahi dikhata (NFR-11)."""
    response = app_client.post("/api/auth/extension-token", json=body)
    assert response.status_code == 400
    assert "x" * 50 not in response.text


def test_code_requests_are_rate_limited(db: Database) -> None:
    """Minute mein had se zyada code requests 429."""
    client = TestClient(create_app(configured_settings(extension_code_rate_per_minute=2), db=db))
    user = signup(client)
    assert client.post("/api/auth/extension-code", headers=user["headers"]).status_code == 201
    assert client.post("/api/auth/extension-code", headers=user["headers"]).status_code == 201
    third = client.post("/api/auth/extension-code", headers=user["headers"])
    assert third.status_code == 429 and third.json()["error"] == "too_many_requests"


def test_deleting_data_removes_unused_codes(app_client: TestClient, db: Database) -> None:
    """FR-004: data delete par bache hue extension codes bhi mit jate hain."""
    user = signup(app_client)
    new_code(app_client, user["headers"])
    response = app_client.request(
        "DELETE",
        "/api/account/data",
        json={"action": "delete_data", "confirm": "delete_data"},
        headers=user["headers"],
    )
    assert response.status_code == 200 and "extension_login_codes" in response.json()["deleted"]
    assert db.extension_login_codes.count_documents({}) == 0
