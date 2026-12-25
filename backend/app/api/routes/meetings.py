"""M-04 meeting endpoints: API-10 (create), API-11 (metadata + join state), API-12 (end), host controls
(remove, mute), ICE servers, signaling socket.

FR-013, FR-014, FR-016, FR-017, BR-06, TBD-04, NFR-05. Remove and mute are additions approved by the user
(FR-017 asks for them; the SRS lists only API-12 for ending). The waiting room (admit / deny / on-off) is an
addition to the SRS text approved by the user (Figure 4.14 scene 2).
"""

from fastapi import APIRouter, WebSocket
from starlette.concurrency import run_in_threadpool

from app.core.db import utcnow
from app.core.deps import CurrentUser, DbDep, SettingsDep
from app.core.rate_limit import check_rate_limit
from app.models.meeting import (
    HostActionOut,
    IceServersOut,
    MeetingCreate,
    MeetingOut,
    WaitingRoomOut,
    WaitingRoomUpdate,
)
from app.services import course_service, meeting_service, signaling

router = APIRouter(tags=["meetings"])


@router.post("/api/courses/{course_id}/meetings", status_code=201)
def create(course_id: str, body: MeetingCreate, user: CurrentUser, db: DbDep, settings: SettingsDep) -> MeetingOut:
    """API-10, FR-013, UC-09: apne course par meeting; link sirf kamyab save ke baad (429 creation quota)."""
    course = course_service.get_owned_course(db, user["_id"], course_id)
    check_rate_limit(db, "meeting_create", user["_id"], settings.meeting_create_rate_per_minute)
    meeting = meeting_service.create_meeting(db, settings, user, course, body.title, body.waiting_room)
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


@router.post("/api/meetings/{link}/waiting/{user_id}/admit")
async def admit(
    link: str, user_id: str, user: CurrentUser, db: DbDep, settings: SettingsDep, websocket_hub: signaling.HubDep
) -> HostActionOut:
    """Waiting room (BR-06): sirf host intezar wale ko andar bulaye; room bhara ho to 409."""
    meeting = await run_in_threadpool(meeting_service.find_meeting, db, link)
    meeting_service.require_host(meeting, user["_id"])
    target = meeting_service.parse_target(meeting, user_id)
    if not websocket_hub.is_waiting(link, target):
        raise meeting_service.waiting_not_found()
    if len(websocket_hub.peers(link)) >= settings.meeting_max_participants:
        raise meeting_service.meeting_full_error()
    await run_in_threadpool(meeting_service.admit_users, db, meeting, [target])
    await signaling.admit(websocket_hub, link, [target])
    return HostActionOut(user_id=str(target), action="admitted")


@router.post("/api/meetings/{link}/waiting/{user_id}/deny")
async def deny(link: str, user_id: str, user: CurrentUser, db: DbDep, websocket_hub: signaling.HubDep) -> HostActionOut:
    """Waiting room (BR-06): sirf host inkaar kare; wo shakhs dobara ask kar sakta hai (user ka faisla)."""
    meeting = await run_in_threadpool(meeting_service.find_meeting, db, link)
    meeting_service.require_host(meeting, user["_id"])
    target = meeting_service.parse_target(meeting, user_id)
    if not await signaling.deny(websocket_hub, link, target):
        raise meeting_service.waiting_not_found()
    return HostActionOut(user_id=str(target), action="denied")


@router.post("/api/meetings/{link}/waiting-room")
async def waiting_room(
    link: str,
    body: WaitingRoomUpdate,
    user: CurrentUser,
    db: DbDep,
    settings: SettingsDep,
    websocket_hub: signaling.HubDep,
) -> WaitingRoomOut:
    """Host meeting ke dauran waiting room on/off kare; off par intezar wale (jagah tak) andar aa jate hain."""
    meeting = await run_in_threadpool(meeting_service.find_meeting, db, link)
    meeting_service.require_host(meeting, user["_id"])
    await run_in_threadpool(meeting_service.set_waiting_room, db, meeting, body.enabled)
    admitted = []
    if body.enabled:
        # jo pehle se andar hain wo refresh par intezar mein na jayein
        inside = [p.user_id for p in websocket_hub.peers(link) if not p.is_host]
        await run_in_threadpool(meeting_service.admit_users, db, meeting, inside)
    else:
        room_left = settings.meeting_max_participants - len(websocket_hub.peers(link))
        admitted = websocket_hub.waiting_user_ids(link)[: max(0, room_left)]
        await run_in_threadpool(meeting_service.admit_users, db, meeting, admitted)
        await signaling.admit(websocket_hub, link, admitted)
    return WaitingRoomOut(waiting_room=body.enabled, admitted=len(admitted))


@router.get("/api/meetings/{link}/ice-servers")
def ice_servers(link: str, user: CurrentUser, db: DbDep, settings: SettingsDep) -> IceServersOut:
    """TBD-04: STUN/TURN sirf us ko jo is meeting mein aa sakta hai; TURN credential kabhi client code mein nahi.

    Waiting room: host ke admit karne se pehle 403 (intezar wale ko TURN credentials nahi milte).
    """
    meeting = meeting_service.find_meeting(db, link)
    meeting_service.check_can_join(meeting, user["_id"])
    meeting_service.check_admitted(meeting, user["_id"])
    return meeting_service.ice_servers(settings)


@router.websocket("/ws/meetings/{link}")
async def meeting_socket(websocket: WebSocket, link: str) -> None:
    """Signaling (TBD-04): pehla message JWT; phir offer/answer/ICE sirf isi meeting ke peers tak."""
    app = websocket.app
    await signaling.meeting_session(websocket, link, app.state.settings, app.state.db, app.state.meeting_hub)
