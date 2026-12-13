"""Shared pytest fixtures for the backend."""

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app


def make_settings(**overrides) -> Settings:
    """Tests ke liye Settings banata hai jo asli backend/.env ko nahi parhti."""
    return Settings(_env_file=None, **overrides)


@pytest.fixture
def client() -> TestClient:
    """Bina kisi key ke bani hui app ka test client deta hai."""
    return TestClient(create_app(make_settings()))
