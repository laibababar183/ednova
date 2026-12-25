"""M-04 meeting API models (API-10, API-11, API-12, FR-013, FR-014, FR-016, FR-017, SRS 4.4 Meeting)."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

MeetingStatus = Literal["active", "ended"]
MAX_TITLE_CHARS = 120


class MeetingCreate(BaseModel):
    """API-10 request: optional meeting title (UC-09 step 2) aur waiting room (Figure 4.14 scene 2).

    Waiting room SRS ke text se addition hai, user ki manzoori se; default on (storyboard jaisa).
    """

    title: str | None = Field(default=None, max_length=MAX_TITLE_CHARS)
    waiting_room: bool = True


class WaitingRoomUpdate(BaseModel):
    """Host meeting ke dauran waiting room on/off kare."""

    enabled: bool


class WaitingRoomOut(BaseModel):
    """Toggle ka jawab: nayi halat, aur off karne par kitne log andar aaye."""

    waiting_room: bool
    admitted: int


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
    # Waiting room: jo abhi admit nahi hua use participants ki list nahi milti (khali), needs_admission true
    waiting_room: bool
    needs_admission: bool
    active_participants: list[ActiveParticipant]
    created_at: datetime
    started_at: datetime | None
    ended_at: datetime | None


class HostActionOut(BaseModel):
    """FR-017 host action (mute / remove) ka jawab: kis par kya hua."""

    user_id: str
    action: Literal["muted", "removed", "admitted", "denied"]


class IceServer(BaseModel):
    """WebRTC RTCIceServer: STUN ya TURN (TURN ke saath username/credential)."""

    urls: list[str]
    username: str | None = None
    credential: str | None = None


class IceServersOut(BaseModel):
    """GET /api/meetings/{id}/ice-servers: sirf meeting ke members ko (TBD-04 decision)."""

    ice_servers: list[IceServer]
    turn_configured: bool
