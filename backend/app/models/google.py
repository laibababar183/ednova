"""Google connection request/response schemas (API-03, FR-002)."""

from pydantic import BaseModel, Field


class ConnectUrlResponse(BaseModel):
    """Google consent screen ka URL; website browser ko yahan bhejti hai (API-03)."""

    url: str


class GoogleSessionRequest(BaseModel):
    """Google sign-in ke baad mila ek-baar wala code (UC-01 2a)."""

    code: str = Field(min_length=1, max_length=200)
