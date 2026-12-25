"""M-04 meetings: create, find by link, participant records and ICE servers.

FR-013 (unique link + course), FR-014 (valid / invalid / ended link), FR-021 groundwork (participant
records for M-05 notes access), TBD-04 (ICE servers from settings, only for meeting members).
"""

import secrets
from datetime import datetime

from bson import ObjectId
from pymongo.database import Database

from app.core.config import Settings
from app.core.db import utcnow
from app.core.errors import AppError
from app.models.meeting import ActiveParticipant, IceServer, IceServersOut, MeetingOut
from app.services.account_deletion import DeletionContext, DeletionStep, register_data_step

# 22 URL-safe characters (~128 bits): share link ka andaza lagana mumkin nahi
LINK_TOKEN_BYTES = 16
MAX_LINK_CHARS = 64


def not_found() -> AppError:
    """FR-014, UC-10 exception: ghalat link (404)."""
    return AppError(404, "meeting_not_found", "This meeting link is not valid. Check the link and try again.")


def ended() -> AppError:
    """FR-014, UC-10 exception: khatam ho chuki meeting ka link (410)."""
    return AppError(410, "meeting_ended", "This meeting has ended.")


def removed() -> AppError:
    """FR-017: host ne hata diya to wapas nahi aa sakta."""
    return AppError(403, "meeting_removed", "The host removed you from this meeting.")


def create_meeting(db: Database, settings: Settings, user: dict, course: dict, title: str | None) -> dict:
    """FR-013, UC-09: course ke saath meeting aur unique link; banane wala host (BR-06).

    Link tabhi wapas jata hai jab DB mein meeting save ho chuki ho, takay jhoota link kabhi na dikhe.
    """
    clean_title = (title or "").strip() or f"{course['name']} meeting"
    doc = {
        "link_token": secrets.token_urlsafe(LINK_TOKEN_BYTES),
        "course_id": course["_id"],
        "course_name": course["name"],
        "host_user_id": user["_id"],
        "title": clean_title,
        "status": "active",
        "participants": [],  # FR-021: har join karne wala (user_id, name, joined_at, left_at)
        "removed_user_ids": [],  # FR-017: hataye gaye log
        "created_at": utcnow(),
        "started_at": None,
        "ended_at": None,
    }
    doc["_id"] = db.meetings.insert_one(doc).inserted_id
    return doc


def find_meeting(db: Database, link_token: str) -> dict:
    """Link se meeting; na mile to 404, khatam ho to 410 (FR-014, API-11)."""
    if not link_token or len(link_token) > MAX_LINK_CHARS:
        raise not_found()
    meeting = db.meetings.find_one({"link_token": link_token})
    if meeting is None:
        raise not_found()
    if meeting["status"] == "ended":
        raise ended()
    return meeting


def check_can_join(meeting: dict, user_id: ObjectId) -> None:
    """Signed-in user join kar sakta hai, jab tak host ne use hataya na ho (FR-014, FR-017)."""
    if user_id in meeting.get("removed_user_ids", []):
        raise removed()


def share_url(settings: Settings, meeting: dict) -> str:
    """Website ka meeting page (decided: meeting room website par)."""
    return f"{settings.frontend_url.rstrip('/')}/meetings/{meeting['link_token']}"


def meeting_out(settings: Settings, meeting: dict, user_id: ObjectId, active: list[ActiveParticipant]) -> MeetingOut:
    """API response; host_user_id aur andar ka _id bahar nahi jate (sirf is_host)."""
    return MeetingOut(
        id=meeting["link_token"],
        course_id=str(meeting["course_id"]),
        course_name=meeting["course_name"],
        title=meeting["title"],
        status=meeting["status"],
        share_url=share_url(settings, meeting),
        is_host=meeting["host_user_id"] == user_id,
        max_participants=settings.meeting_max_participants,
        active_participants=active,
        created_at=meeting["created_at"],
        started_at=meeting.get("started_at"),
        ended_at=meeting.get("ended_at"),
    )


def record_join(db: Database, meeting_id: ObjectId, user: dict, at: datetime) -> str:
    """FR-021 groundwork: participant ka record (har join ek entry); pehle join par started_at. Entry id deta hai."""
    entry_id = secrets.token_hex(8)
    entry = {"entry_id": entry_id, "user_id": user["_id"], "name": user["name"], "joined_at": at, "left_at": None}
    db.meetings.update_one({"_id": meeting_id}, {"$push": {"participants": entry}})
    db.meetings.update_one({"_id": meeting_id, "started_at": None}, {"$set": {"started_at": at}})
    return entry_id


def record_leave(db: Database, meeting_id: ObjectId, entry_id: str, at: datetime) -> None:
    """Isi join wali entry mein left_at likhta hai."""
    db.meetings.update_one(
        {"_id": meeting_id, "participants.entry_id": entry_id}, {"$set": {"participants.$.left_at": at}}
    )


def _split(value: str) -> list[str]:
    """Comma se alag URLs ki list."""
    return [item.strip() for item in value.split(",") if item.strip()]


def ice_servers(settings: Settings) -> IceServersOut:
    """TBD-04: STUN hamesha; TURN tabhi jab teeno values .env mein hon (credential sirf members ko)."""
    servers = []
    if _split(settings.stun_urls):
        servers.append(IceServer(urls=_split(settings.stun_urls)))
    turn = settings.configured_services()["turn"]
    if turn:
        servers.append(
            IceServer(
                urls=_split(settings.turn_urls), username=settings.turn_username, credential=settings.turn_credential
            )
        )
    return IceServersOut(ice_servers=servers, turn_configured=turn)


def _delete_meetings(ctx: DeletionContext) -> None:
    """FR-004: user ki host ki hui meetings mitti hain, aur doosri meetings se us ka participant record."""
    ctx.db.meetings.delete_many({"host_user_id": ctx.user_id})
    ctx.db.meetings.update_many(
        {"participants.user_id": ctx.user_id},
        {"$pull": {"participants": {"user_id": ctx.user_id}, "removed_user_ids": ctx.user_id}},
    )


register_data_step(DeletionStep("meetings", _delete_meetings))
