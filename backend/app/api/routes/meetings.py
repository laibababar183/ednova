"""M-04 meeting endpoints: API-10 (create), API-11 (metadata + join state), ICE servers, signaling socket.

FR-013, FR-014, FR-016, TBD-04, NFR-05. Host controls (API-12, FR-017) come with the full M-04 after the PoC.
"""

from fastapi import APIRouter, WebSocket

from app.core.deps import CurrentUser, DbDep, SettingsDep
from app.core.rate_limit import check_rate_limit
from app.models.meeting import IceServersOut, MeetingCreate, MeetingOut
from app.services import course_service, meeting_service, signaling

router = APIRouter(tags=["meetings"])


@router.post("/api/courses/{course_id}/meetings", status_code=201)
def create(course_id: str, body: MeetingCreate, user: CurrentUser, db: DbDep, settings: SettingsDep) -> MeetingOut:
    """API-10, FR-013, UC-09: apne course par meeting; link sirf kamyab save ke baad (429 creation quota)."""
    course = course_service.get_owned_course(db, user["_id"], course_id)
    check_rate_limit(db, "meeting_create", user["_id"], settings.meeting_create_rate_per_minute)
    meeting = meeting_service.create_meeting(db, settings, user, course, body.title)
    return meeting_service.meeting_out(settings, meeting, user["_id"], [])


@router.get("/api/meetings/{link}")
def get_meeting(
    link: str, user: CurrentUser, db: DbDep, settings: SettingsDep, websocket_hub: signaling.HubDep
) -> MeetingOut:
    """API-11, FR-014: link check (404 ghalat, 410 khatam, 403 hataya gaya) aur maujooda participants."""
    meeting = meeting_service.find_meeting(db, link)
    meeting_service.check_can_join(meeting, user["_id"])
    return meeting_service.meeting_out(settings, meeting, user["_id"], websocket_hub.active_participants(link))


@router.get("/api/meetings/{link}/ice-servers")
def ice_servers(link: str, user: CurrentUser, db: DbDep, settings: SettingsDep) -> IceServersOut:
    """TBD-04: STUN/TURN sirf us ko jo is meeting mein aa sakta hai; TURN credential kabhi client code mein nahi."""
    meeting = meeting_service.find_meeting(db, link)
    meeting_service.check_can_join(meeting, user["_id"])
    return meeting_service.ice_servers(settings)


@router.websocket("/ws/meetings/{link}")
async def meeting_socket(websocket: WebSocket, link: str) -> None:
    """Signaling (TBD-04): pehla message JWT; phir offer/answer/ICE sirf isi meeting ke peers tak."""
    app = websocket.app
    await signaling.meeting_session(websocket, link, app.state.settings, app.state.db, app.state.meeting_hub)
