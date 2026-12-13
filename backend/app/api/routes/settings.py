"""Account settings endpoints (API-15, FR-025)."""

from fastapi import APIRouter

from app.core.deps import CurrentUser, DbDep
from app.models.settings import SettingsResponse, SettingsUpdate
from app.services import settings_service

router = APIRouter(prefix="/api/settings", tags=["settings"])


@router.get("")
def read_settings(user: CurrentUser, db: DbDep) -> SettingsResponse:
    """API-15: Google connection status, preferences aur subscription status."""
    return settings_service.settings_view(db, user)


@router.patch("")
def update_settings(data: SettingsUpdate, user: CurrentUser, db: DbDep) -> SettingsResponse:
    """FR-025: preferences save karta hai aur nayi settings deta hai."""
    return settings_service.update_settings(db, user, data)
