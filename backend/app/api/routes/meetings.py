"""M-04 meeting endpoints: API-10 (create), API-11 (metadata + join state), API-12 (end), host controls
(remove, mute), ICE servers, signaling socket.

FR-013, FR-014, FR-016, FR-017, BR-06, TBD-04, NFR-05. Remove and mute are additions approved by the user
(FR-017 asks for them; the SRS lists only API-12 for ending).
"""

from fastapi import APIRouter, WebSocket
from starlette.concurrency import run_in_threadpool

from app.core.db import utcnow
from app.core.deps import CurrentUser, DbDep, SettingsDep
from app.core.rate_limit import check_rate_limit
from app.models.meeting import HostActionOut, IceServersOut, MeetingCreate, MeetingOut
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


@router.post("/api/meetings/{link}/end")
async def end(
    link: str, user: CurrentUser, db: DbDep, settings: SettingsDep, websocket_hub: signaling.HubDep
) -> MeetingOut:
    """API-12, FR-017, UT-07: sirf host meeting sab ke liye khatam kare (BR-06); link phir 410 deta hai."""
    meeting = await run_in_threadpool(meeting_service.find_meeting, db, link)
    meeting_service.require_host(meeting, user["_id"])
    ended = await run_in_threadpool(meeting_service.end_meeting, db, meeting, utcnow())
    await signaling.end_for_everyone(websocket_hub, link)
    return meeting_service.meeting_out(settings, ended, user["_id"], [])


@router.post("/api/meetings/{link}/participants/{user_id}/remove")
async def remove(
    link: str, user_id: str, user: CurrentUser, db: DbDep, websocket_hub: signaling.HubDep
) -> HostActionOut:
    """FR-017, BR-06: host kisi participant ko nikale; wo isi link se dobara nahi aa sakta."""
    meeting = await run_in_threadpool(meeting_service.find_meeting, db, link)
    meeting_service.require_host(meeting, user["_id"])
    target = meeting_service.parse_target(meeting, user_id)
    if websocket_hub.find_user(link, target) is None:
        raise meeting_service.participant_not_found()
    await run_in_threadpool(meeting_service.remove_participant, db, meeting, target)
    await signaling.remove_from_meeting(websocket_hub, link, target)
    return HostActionOut(user_id=str(target), action="removed")


@router.post("/api/meetings/{link}/participants/{user_id}/mute")
async def mute(link: str, user_id: str, user: CurrentUser, db: DbDep, websocket_hub: signaling.HubDep) -> HostActionOut:
    """FR-017, BR-06: host kisi participant ka mic band karwaye (sirf us ko message jata hai)."""
    meeting = await run_in_threadpool(meeting_service.find_meeting, db, link)
    meeting_service.require_host(meeting, user["_id"])
    target = meeting_service.parse_target(meeting, user_id)
    peer = websocket_hub.find_user(link, target)
    if peer is None:
        raise meeting_service.participant_not_found()
    await signaling.mute_participant(peer)
    return HostActionOut(user_id=str(target), action="muted")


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
