"""Shared pytest fixtures. Everything runs offline: mongomock for MongoDB, fakes for Google, test-only keys."""

import bcrypt
import mongomock
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from pymongo.database import Database

from app.core.config import Settings
from app.core.db import ensure_indexes
from app.integrations.google_client import get_google_client, get_optional_google_client
from app.integrations.llm import get_llm, get_optional_llm
from app.integrations.vector_store import get_optional_vector_store, get_vector_store
from app.main import create_app
from tests.fakes import FakeGoogleClient, FakeLLM, FakeVectorStore

TEST_JWT_SECRET = "test-jwt-secret-that-is-long-enough-for-hs256"

_real_gensalt = bcrypt.gensalt


@pytest.fixture(autouse=True)
def fast_bcrypt(monkeypatch: pytest.MonkeyPatch) -> None:
    """Tests mein bcrypt ke rounds kam karta hai takay tests tez chalein (production mein default rounds)."""
    monkeypatch.setattr(bcrypt, "gensalt", lambda rounds=4, prefix=b"2b": _real_gensalt(4, prefix))


def make_settings(**overrides) -> Settings:
    """Tests ke liye Settings banata hai jo asli backend/.env ko nahi parhti.

    Background scheduler tests mein band rehta hai, jab tak koi test khud `sync_enabled=True` na de.
    """
    return Settings(_env_file=None, **{"sync_enabled": False, **overrides})


def configured_settings(**overrides) -> Settings:
    """Auth keys ke saath test settings (keys sirf test ke liye bani hain, asli nahi)."""
    values = {
        "jwt_secret": TEST_JWT_SECRET,
        "token_encryption_key": Fernet.generate_key().decode(),
        **overrides,
    }
    return make_settings(**values)


def make_db() -> Database:
    """Naya in-memory mongomock database, indexes ke saath."""
    db = mongomock.MongoClient(tz_aware=True)["ednova_test"]
    ensure_indexes(db)
    return db


@pytest.fixture
def client() -> TestClient:
    """Bina kisi key ke bani hui app ka test client deta hai."""
    return TestClient(create_app(make_settings(), db=make_db()))


@pytest.fixture
def db() -> Database:
    """Har test ke liye alag in-memory database."""
    return make_db()


@pytest.fixture
def settings() -> Settings:
    """Auth keys wali test settings."""
    return configured_settings()


@pytest.fixture
def fake_google() -> FakeGoogleClient:
    """Har test ke liye naya fake Google client."""
    return FakeGoogleClient()


@pytest.fixture
def fake_store() -> FakeVectorStore:
    """Har test ke liye naya in-memory vector store (Pinecone ki jagah)."""
    return FakeVectorStore()


@pytest.fixture
def fake_llm() -> FakeLLM:
    """Har test ke liye naya fake LLM (Groq ki jagah)."""
    return FakeLLM()


@pytest.fixture
def app_client(
    settings: Settings, db: Database, fake_google: FakeGoogleClient, fake_store: FakeVectorStore, fake_llm: FakeLLM
) -> TestClient:
    """Configured settings, mongomock DB, fake Google, vector store aur LLM wali app (redirects follow nahi karta)."""
    app = create_app(settings, db=db)
    app.dependency_overrides[get_google_client] = lambda: fake_google
    app.dependency_overrides[get_optional_google_client] = lambda: fake_google
    app.dependency_overrides[get_vector_store] = lambda: fake_store
    app.dependency_overrides[get_optional_vector_store] = lambda: fake_store
    app.dependency_overrides[get_llm] = lambda: fake_llm
    app.dependency_overrides[get_optional_llm] = lambda: fake_llm
    return TestClient(app, follow_redirects=False)


def signup(client: TestClient, email: str = "student1@example.com", name: str = "Ali") -> dict:
    """Test user register karta hai aur {"token", "id", "headers"} deta hai."""
    response = client.post("/api/auth/register", json={"name": name, "email": email, "password": "Str0ng-pass!"})
    assert response.status_code == 201, response.text
    body = response.json()
    return {
        "token": body["access_token"],
        "id": body["user"]["id"],
        "headers": {"Authorization": f"Bearer {body['access_token']}"},
    }
