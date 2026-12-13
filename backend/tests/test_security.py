"""Tests for password hashing, JWTs and token encryption (FR-001, FR-002, SEC-01)."""

from datetime import timedelta

import jwt
import pytest
from cryptography.fernet import Fernet

from app.core.errors import ServiceNotConfigured
from app.core.security import (
    JWT_ALGORITHM,
    InvalidTokenError,
    TokenCipher,
    create_access_token,
    create_signed_token,
    decode_access_token,
    decode_signed_token,
    hash_code,
    hash_password,
    new_one_time_code,
    verify_password,
)
from tests.conftest import TEST_JWT_SECRET, configured_settings, make_settings


def test_password_hash_roundtrip_and_never_plaintext() -> None:
    """FR-001: hash asli password se alag ho aur sahi password verify ho."""
    hashed = hash_password("Str0ng-pass!")
    assert hashed != "Str0ng-pass!"
    assert verify_password("Str0ng-pass!", hashed) is True
    assert verify_password("wrong-pass", hashed) is False


def test_verify_password_handles_missing_or_broken_hash() -> None:
    """Google-only account (hash nahi) ya kharab hash par login fail ho, crash nahi."""
    assert verify_password("anything", None) is False
    assert verify_password("anything", "not-a-bcrypt-hash") is False


def test_access_token_roundtrip() -> None:
    """Access token se wahi user ID wapas mile."""
    settings = configured_settings()
    token = create_access_token("user-123", settings)
    assert decode_access_token(token, settings) == "user-123"


def test_expired_token_is_rejected() -> None:
    """Expired token reject ho (UC-02: session expire hone par dobara sign in)."""
    settings = configured_settings()
    token = create_signed_token({"sub": "u1"}, "access", timedelta(seconds=-1), settings)
    with pytest.raises(InvalidTokenError):
        decode_access_token(token, settings)


def test_token_signed_with_other_secret_is_rejected() -> None:
    """Kisi aur secret se bana token kabool na ho."""
    forged = create_access_token("u1", configured_settings(jwt_secret="another-secret-of-enough-length-123"))
    with pytest.raises(InvalidTokenError):
        decode_access_token(forged, configured_settings())


def test_token_for_other_purpose_is_rejected() -> None:
    """OAuth state token ko login token ki tarah use na kiya ja sake."""
    settings = configured_settings()
    state = create_signed_token({"sub": "u1"}, "google_state", timedelta(minutes=5), settings)
    with pytest.raises(InvalidTokenError):
        decode_access_token(state, settings)
    assert decode_signed_token(state, "google_state", settings)["sub"] == "u1"


def test_token_without_subject_is_rejected() -> None:
    """Bina 'sub' wala access token reject ho."""
    settings = configured_settings()
    token = jwt.encode({"purpose": "access"}, TEST_JWT_SECRET, algorithm=JWT_ALGORITHM)
    with pytest.raises(InvalidTokenError):
        decode_access_token(token, settings)


def test_missing_jwt_secret_means_service_not_configured() -> None:
    """JWT_SECRET khali ho to 503 wala error, crash nahi."""
    with pytest.raises(ServiceNotConfigured):
        create_access_token("u1", make_settings())


def test_token_cipher_roundtrip_and_ciphertext_hides_value() -> None:
    """SEC-01: Google token encrypted form mein plain value na dikhaye aur wapas decrypt ho."""
    cipher = TokenCipher(configured_settings())
    encrypted = cipher.encrypt("ya29.google-access-token")
    assert "ya29" not in encrypted
    assert cipher.decrypt(encrypted) == "ya29.google-access-token"


def test_token_cipher_rejects_data_from_another_key() -> None:
    """Doosri key se encrypted data decrypt na ho."""
    other = TokenCipher(configured_settings(token_encryption_key=Fernet.generate_key().decode()))
    encrypted = other.encrypt("secret")
    with pytest.raises(InvalidTokenError):
        TokenCipher(configured_settings()).decrypt(encrypted)


@pytest.mark.parametrize("key", ["", "not-a-valid-fernet-key"])
def test_token_cipher_requires_valid_key(key: str) -> None:
    """Encryption key na ho ya ghalat ho to service not configured."""
    with pytest.raises(ServiceNotConfigured):
        TokenCipher(make_settings(token_encryption_key=key))


def test_one_time_codes_are_random_and_hashed() -> None:
    """Ek-baar wale codes har baar alag hon aur hash asli code jaisa na ho."""
    first, second = new_one_time_code(), new_one_time_code()
    assert first != second
    assert hash_code(first) != first
    assert hash_code(first) == hash_code(first)
