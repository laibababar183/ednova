"""M-04 meeting API models (API-10, API-11, API-12, FR-013, FR-014, FR-016, FR-017, SRS 4.4 Meeting)."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

MeetingStatus = Literal["active", "ended"]
MAX_TITLE_CHARS = 120


class MeetingCreate(BaseModel):
    """API-10 request: optional meeting title (UC-09 step 2)."""

    title: str | None = Field(default=None, max_length=MAX_TITLE_CHARS)


class ActiveParticipant(BaseModel):
    """Meeting mein is waqt maujood shakhs (FR-016 participant list)."""

    user_id: str
    name: str
    is_host: bool


class MeetingOut(BaseModel):
    """API-10/API-11 response. `id` hi share link ka token hai (unguessable); andar ka DB id bahar nahi jata."""

    id: str
    course_id: str
    course_name: str
    title: str
    status: MeetingStatus
    share_url: str
    is_host: bool
    max_participants: int
    active_participants: list[ActiveParticipant]
    created_at: datetime
    started_at: datetime | None
    ended_at: datetime | None


class HostActionOut(BaseModel):
    """FR-017 host action (mute / remove) ka jawab: kis par kya hua."""

    user_id: str
    action: Literal["muted", "removed"]


class IceServer(BaseModel):
    """WebRTC RTCIceServer: STUN ya TURN (TURN ke saath username/credential)."""

    urls: list[str]
    username: str | None = None
    credential: str | None = None


class IceServersOut(BaseModel):
    """GET /api/meetings/{id}/ice-servers: sirf meeting ke members ko (TBD-04 decision)."""

    ice_servers: list[IceServer]
    turn_configured: bool
