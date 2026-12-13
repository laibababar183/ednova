"""Tests for MongoDB indexes, error responses and the signed-in user dependency (NFR-05, NFR-09, NFR-11)."""

from datetime import timedelta

import pytest
from bson import ObjectId
from fastapi.testclient import TestClient
from pymongo.database import Database
from pymongo.errors import DuplicateKeyError

from app.core.config import Settings
from app.core.db import as_utc, try_ensure_indexes, utcnow
from app.core.deps import CurrentUser
from app.core.security import create_access_token, create_signed_token
from app.main import create_app


def test_email_must_be_unique(db: Database) -> None:
    """SRS 4.4: ek email se do accounts na ban saken."""
    db.users.insert_one({"email": "student1@example.com"})
    with pytest.raises(DuplicateKeyError):
        db.users.insert_one({"email": "student1@example.com"})


def test_course_unique_per_user_but_shared_across_users(db: Database) -> None:
    """Ek user ke paas ek GCR course do baar na ho, lekin do users same course rakh saken."""
    db.courses.insert_one({"user_id": "u1", "gcr_course_id": "c1"})
    db.courses.insert_one({"user_id": "u2", "gcr_course_id": "c1"})
    with pytest.raises(DuplicateKeyError):
        db.courses.insert_one({"user_id": "u1", "gcr_course_id": "c1"})


def test_try_ensure_indexes_survives_database_errors() -> None:
    """Mongo band ho to bhi startup crash na ho."""

    class BrokenDb:
        """Har collection access par error deta hai."""

        def __getattr__(self, name: str):
            raise ConnectionError("mongo down")

    try_ensure_indexes(BrokenDb())  # must not raise


def test_as_utc_normalizes_naive_datetimes() -> None:
    """Naive datetime ko UTC maana jaye."""
    naive = utcnow().replace(tzinfo=None)
    assert as_utc(naive).tzinfo is not None


def _client_with_me_route(settings: Settings, db: Database) -> TestClient:
    """Aisi app jis mein ek protected route ho jo signed-in user ki ID deta hai."""
    app = create_app(settings, db=db)

    @app.get("/me-test")
    def me(user: CurrentUser) -> dict:
        """Test route: signed-in user ki ID wapas karta hai."""
        return {"id": str(user["_id"])}

    return TestClient(app)


def _insert_user(db: Database, status: str = "active") -> str:
    """Test user DB mein daalta hai aur uski ID deta hai."""
    return str(db.users.insert_one({"email": "student1@example.com", "status": status}).inserted_id)


def test_valid_token_returns_user(settings: Settings, db: Database) -> None:
    """Sahi token par wahi user mile."""
    user_id = _insert_user(db)
    client = _client_with_me_route(settings, db)
    token = create_access_token(user_id, settings)
    response = client.get("/me-test", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200
    assert response.json() == {"id": user_id}


@pytest.mark.parametrize(
    "header",
    [None, "Bearer not-a-jwt", "Basic abc"],
)
def test_missing_or_bad_token_is_401(settings: Settings, db: Database, header: str | None) -> None:
    """Token na ho ya ghalat ho to 401, aur ek jaisa safe message."""
    client = _client_with_me_route(settings, db)
    headers = {"Authorization": header} if header else {}
    response = client.get("/me-test", headers=headers)
    assert response.status_code == 401
    assert response.json()["error"] == "unauthorized"
    assert "correlation_id" in response.json()


def test_token_for_deleted_or_unknown_user_is_401(settings: Settings, db: Database) -> None:
    """Delete hue ya na milne wale user ka token kaam na kare (FR-007: deleted data return na ho)."""
    client = _client_with_me_route(settings, db)
    deleted_id = _insert_user(db, status="deleted")
    for user_id in (deleted_id, str(ObjectId()), "not-an-object-id"):
        token = create_access_token(user_id, settings)
        assert client.get("/me-test", headers={"Authorization": f"Bearer {token}"}).status_code == 401


def test_expired_token_is_401(settings: Settings, db: Database) -> None:
    """Expired session par 401 (FT-12 ka backend hissa)."""
    user_id = _insert_user(db)
    client = _client_with_me_route(settings, db)
    token = create_signed_token({"sub": user_id}, "access", timedelta(seconds=-5), settings)
    assert client.get("/me-test", headers={"Authorization": f"Bearer {token}"}).status_code == 401
