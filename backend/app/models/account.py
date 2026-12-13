"""Disconnect/delete request and result schemas (API-16, FR-004, UC-14, UC-15, BR-03)."""

from typing import Literal

from pydantic import BaseModel, ConfigDict

AccountAction = Literal["disconnect_google", "delete_data", "delete_account"]


class AccountDataRequest(BaseModel):
    """Destructive action ka input. `confirm` mein wahi action dobara likhna hota hai (BR-03)."""

    model_config = ConfigDict(extra="forbid")

    action: AccountAction
    confirm: str = ""


class AccountDataResult(BaseModel):
    """Action ka nateeja; partial failure mein `failed` steps dikhte hain (UC-15 exceptions)."""

    action: AccountAction
    status: Literal["completed", "partial"]
    deleted: list[str]
    failed: list[str]
    google_revoked: bool | None
    message: str
