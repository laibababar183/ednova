"""Account settings schemas (API-15, FR-025, UC-14)."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict

from app.models.user import UserOut

GoogleStatus = Literal["not_connected", "active", "reauth_required"]


class GoogleConnectionView(BaseModel):
    """Google connection ki safe info; koi token nahi (BR-01, NFR-04)."""

    status: GoogleStatus
    email: str | None = None
    connected_at: datetime | None = None
    courses_fetched_at: datetime | None = None


class Preferences(BaseModel):
    """User ki preferences (FR-025: notification preferences)."""

    email_notifications: bool = True


class PreferencesUpdate(BaseModel):
    """Preferences ka partial update; anjaan field par 400 (typo silently ignore na ho)."""

    model_config = ConfigDict(extra="forbid")

    email_notifications: bool | None = None


class SettingsUpdate(BaseModel):
    """PATCH /api/settings ka input."""

    model_config = ConfigDict(extra="forbid")

    preferences: PreferencesUpdate


class SubscriptionView(BaseModel):
    """Subscription status; payment provider abhi TBD hai (TBD-06, BR-10)."""

    status: Literal["not_configured"] = "not_configured"


class SettingsResponse(BaseModel):
    """API-15 ka jawab: account, Google connection, preferences aur subscription."""

    user: UserOut
    google: GoogleConnectionView
    preferences: Preferences
    subscription: SubscriptionView
