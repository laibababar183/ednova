"""Tests for backend settings parsing (CI-01, NFR-04)."""

from tests.conftest import make_settings


def test_cors_origins_are_split_and_trimmed() -> None:
    """CORS_ORIGINS comma-separated string se saaf list bane."""
    settings = make_settings(cors_origins=" http://localhost:3000 , chrome-extension://abc ,")
    assert settings.cors_origin_list == ["http://localhost:3000", "chrome-extension://abc"]


def test_google_needs_both_client_id_and_secret() -> None:
    """Google tab hi configured mana jaye jab client ID aur secret dono hon (FR-002)."""
    assert make_settings(google_client_id="id").configured_services()["google"] is False
    both = make_settings(google_client_id="id", google_client_secret="secret")
    assert both.configured_services()["google"] is True


def test_production_flag_is_case_insensitive() -> None:
    """APP_ENV ka case farq na dale."""
    assert make_settings(app_env="Production").is_production is True
    assert make_settings(app_env="development").is_production is False
