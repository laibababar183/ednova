"""Account settings: Google connection view and preferences (FR-025, API-15)."""

from pymongo.database import Database

from app.models.settings import (
    GoogleConnectionView,
    Preferences,
    SettingsResponse,
    SettingsUpdate,
    SubscriptionView,
)
from app.models.user import DEFAULT_PREFERENCES, user_out


def google_view(db: Database, user: dict) -> GoogleConnectionView:
    """Google connection ka status batata hai; tokens kabhi shamil nahi (BR-01)."""
    connection = db.google_connections.find_one({"user_id": user["_id"]})
    if connection is None:
        return GoogleConnectionView(status="not_connected")
    status = "active" if connection.get("status") == "active" else "reauth_required"
    return GoogleConnectionView(
        status=status,
        email=connection.get("google_email"),
        connected_at=connection.get("connected_at"),
        courses_fetched_at=connection.get("courses_fetched_at"),
    )


def settings_view(db: Database, user: dict) -> SettingsResponse:
    """API-15: user ki poori settings ek jagah (website settings page aur extension dono ke liye)."""
    preferences = {**DEFAULT_PREFERENCES, **(user.get("preferences") or {})}
    return SettingsResponse(
        user=user_out(user),
        google=google_view(db, user),
        preferences=Preferences(**preferences),
        subscription=SubscriptionView(),
    )


def update_settings(db: Database, user: dict, update: SettingsUpdate) -> SettingsResponse:
    """FR-025: sirf bheji gayi preferences save karta hai; save ke baad wahi wapas milti hain."""
    changes = update.preferences.model_dump(exclude_none=True)
    if changes:
        db.users.update_one(
            {"_id": user["_id"]},
            {"$set": {f"preferences.{key}": value for key, value in changes.items()}},
        )
        user = db.users.find_one({"_id": user["_id"]})
    return settings_view(db, user)
