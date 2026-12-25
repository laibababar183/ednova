"""M-04 WebRTC signaling over a FastAPI WebSocket (TBD-04 decision; FR-014, FR-016; NFR-05).

Protocol (JSON messages):
- client -> server, first message within AUTH_TIMEOUT_SECONDS: {"type": "auth", "token": "<EDNOVA JWT>"}.
  The token is sent as a message, not in the URL, so it never lands in access logs.
- server -> client: {"type": "welcome", "peer_id", "you", "peers": [...]}; the new peer sends offers to
  every existing peer (existing peers only answer), so two sides never offer at once.
- server -> others: {"type": "peer_joined", "peer"} / {"type": "peer_left", "peer_id"}.
- FR-017 (full M-04, host controls): server -> everyone {"type": "peer_removed", "peer_id"}; the web client
  closes its RTCPeerConnection to that peer, and the removed client closes all connections and stops its tracks.
- client -> server: {"type": "signal", "to": peer_id, "data": {...}} is relayed only to that peer in the
  same meeting as {"type": "signal", "from": peer_id, "data": {...}} (SDP offer/answer, ICE candidates).
- errors: {"type": "error", "code", "message"} and the socket closes with a 44xx code (CLOSE_CODES).
Rooms live in memory (one backend process). Participant joins/leaves are saved on the meeting (FR-021).
"""

import asyncio
import json
import logging
import secrets
from dataclasses import dataclass, field
from datetime import datetime
from typing import Annotated

import anyio
from bson import ObjectId
from bson.errors import InvalidId
from fastapi import Depends, Request, WebSocket, WebSocketDisconnect
from starlette.concurrency import run_in_threadpool

from app.core.config import Settings
from app.core.db import utcnow
from app.core.errors import AppError
from app.core.security import InvalidTokenError, decode_access_token
from app.models.meeting import ActiveParticipant
from app.services import meeting_service

logger = logging.getLogger(__name__)

AUTH_TIMEOUT_SECONDS = 10
MAX_MESSAGE_CHARS = 64_000  # SDP + ICE candidates are a few KB; anything bigger is rejected

# Custom close codes (4000-4999); the web client maps them to clear messages (FR-014, UC-10 exceptions)
CLOSE_CODES = {
    "unauthorized": 4401,
    "meeting_removed": 4403,
    "meeting_not_found": 4404,
    "meeting_ended": 4410,
    "meeting_full": 4429,
    "replaced": 4409,
    "bad_message": 4400,
}


@dataclass
class Peer:
    """Ek WebSocket connection: meeting mein ek shakhs (ek user ka ek hi connection rehta hai)."""

    websocket: WebSocket
    user_id: ObjectId
    name: str
    is_host: bool
    entry_id: str = ""
    peer_id: str = field(default_factory=lambda: secrets.token_hex(8))

    def public(self) -> dict:
        """Doosre participants ko dikhne wali info (FR-016)."""
        return {"peer_id": self.peer_id, "user_id": str(self.user_id), "name": self.name, "is_host": self.is_host}


class MeetingFull(Exception):
    """Room mein pehle hi max participants hain (TBD-04: 6)."""


class MeetingHub:
    """Har meeting (link token) ke maujooda peers; join/leave ek lock ke andar takay capacity sahi rahe."""

    def __init__(self) -> None:
        """Khali hub."""
        self.rooms: dict[str, dict[str, Peer]] = {}
        self._lock = asyncio.Lock()

    def peers(self, link: str) -> list[Peer]:
        """Meeting ke maujooda peers."""
        return list(self.rooms.get(link, {}).values())

    def active_participants(self, link: str) -> list[ActiveParticipant]:
        """FR-016 participant list (API-11 response ke liye)."""
        return [ActiveParticipant(user_id=str(p.user_id), name=p.name, is_host=p.is_host) for p in self.peers(link)]

    async def join(self, link: str, peer: Peer, max_participants: int) -> tuple[list[Peer], Peer | None]:
        """Peer ko room mein daalta hai. Isi user ka purana connection ho to use hata kar wapas deta hai.

        Room bhara ho to MeetingFull (purana connection ginti mein nahi).
        """
        async with self._lock:
            room = self.rooms.setdefault(link, {})
            old = next((p for p in room.values() if p.user_id == peer.user_id), None)
            others = [p for p in room.values() if p is not old]
            if len(others) >= max_participants:
                if not room:
                    self.rooms.pop(link, None)
                raise MeetingFull
            if old is not None:
                room.pop(old.peer_id, None)
            room[peer.peer_id] = peer
            return others, old

    async def leave(self, link: str, peer: Peer) -> bool:
        """Peer ko room se nikalta hai; True agar wo abhi tak room mein tha."""
        async with self._lock:
            room = self.rooms.get(link, {})
            if room.get(peer.peer_id) is not peer:
                return False
            room.pop(peer.peer_id)
            if not room:
                self.rooms.pop(link, None)
            return True

    def find(self, link: str, peer_id: str) -> Peer | None:
        """Isi meeting ka peer (doosri meeting ka kabhi nahi)."""
        return self.rooms.get(link, {}).get(peer_id)


def get_hub(request: Request) -> MeetingHub:
    """App ka meeting hub (create_app mein banta hai)."""
    return request.app.state.meeting_hub


HubDep = Annotated[MeetingHub, Depends(get_hub)]


async def send(peer: Peer, message: dict) -> None:
    """Ek peer ko message; band connection par chup chaap chhod deta hai."""
    try:
        await peer.websocket.send_json(message)
    except Exception:  # noqa: BLE001 - socket band ho chuka ho to baqi meeting chalti rahe
        logger.debug("send to closed peer skipped")


async def broadcast(peers: list[Peer], message: dict) -> None:
    """Kai peers ko ek hi message."""
    await asyncio.gather(*(send(p, message) for p in peers))


async def reject(websocket: WebSocket, code: str, message: str) -> None:
    """Error message bhej kar socket band (UC-10 exceptions saaf dikhte hain)."""
    try:
        await websocket.send_json({"type": "error", "code": code, "message": message})
        await websocket.close(code=CLOSE_CODES[code])
    except Exception:  # noqa: BLE001 - client pehle hi chala gaya
        logger.debug("reject on closed socket skipped")


async def authenticate(websocket: WebSocket, settings: Settings, db) -> dict | None:
    """Pehla message EDNOVA JWT ho (NFR-05); ghalat, der se ya user inactive ho to None."""
    try:
        first = json.loads(await asyncio.wait_for(websocket.receive_text(), AUTH_TIMEOUT_SECONDS))
        if not isinstance(first, dict) or first.get("type") != "auth" or not isinstance(first.get("token"), str):
            return None
        user_id = decode_access_token(first["token"], settings)
        user = await run_in_threadpool(db.users.find_one, {"_id": ObjectId(user_id)})
    except (TimeoutError, ValueError, InvalidTokenError, InvalidId):
        return None
    if user is None or user.get("status") != "active":
        return None
    return user


async def meeting_session(websocket: WebSocket, link: str, settings: Settings, db, hub: MeetingHub) -> None:
    """Ek participant ka poora signaling session: auth, meeting check, join, relay, leave."""
    await websocket.accept()
    user = await authenticate(websocket, settings, db)
    if user is None:
        await reject(websocket, "unauthorized", "Please sign in again.")
        return
    try:
        meeting = await run_in_threadpool(meeting_service.find_meeting, db, link)
        meeting_service.check_can_join(meeting, user["_id"])
    except AppError as exc:
        await reject(websocket, exc.error, exc.message)
        return

    peer = Peer(
        websocket=websocket, user_id=user["_id"], name=user["name"], is_host=meeting["host_user_id"] == user["_id"]
    )
    try:
        others, old = await hub.join(link, peer, settings.meeting_max_participants)
    except MeetingFull:
        await reject(websocket, "meeting_full", "This meeting is full. Please try again later.")
        return
    # Room mein aate hi try/finally: beech mein kahin bhi cancel ho to bhi peer nikle aur record poora ho
    try:
        if old is not None:
            await reject(old.websocket, "replaced", "You joined this meeting from another tab.")
            await broadcast(others, {"type": "peer_left", "peer_id": old.peer_id})
        joined_at: datetime = utcnow()
        peer.entry_id = await run_in_threadpool(meeting_service.record_join, db, meeting["_id"], user, joined_at)
        welcome = {
            "type": "welcome",
            "peer_id": peer.peer_id,
            "you": peer.public(),
            "peers": [p.public() for p in others],
        }
        await send(peer, welcome)
        await broadcast(others, {"type": "peer_joined", "peer": peer.public()})
        await relay_loop(websocket, link, peer, hub)
    except WebSocketDisconnect:
        pass
    finally:
        # Cleanup cancel na ho (server shutdown / client cancel): warna "bhoot" peer room ki jagah gherta
        # aur baqi logon ko peer_left nahi milta
        with anyio.CancelScope(shield=True):
            if await hub.leave(link, peer):
                await broadcast(hub.peers(link), {"type": "peer_left", "peer_id": peer.peer_id})
            if peer.entry_id:
                await run_in_threadpool(meeting_service.record_leave, db, meeting["_id"], peer.entry_id, utcnow())


async def relay_loop(websocket: WebSocket, link: str, peer: Peer, hub: MeetingHub) -> None:
    """Signal messages sirf isi meeting ke target peer tak; bura message error deta hai (socket chalta rehta hai)."""
    while True:
        text = await websocket.receive_text()
        if len(text) > MAX_MESSAGE_CHARS:
            await send(peer, {"type": "error", "code": "message_too_large", "message": "Message too large."})
            continue
        try:
            message = json.loads(text)
        except ValueError:
            message = None
        if not isinstance(message, dict):
            await send(peer, {"type": "error", "code": "bad_message", "message": "Invalid message."})
            continue
        kind = message.get("type")
        if kind == "ping":
            await send(peer, {"type": "pong"})
        elif kind == "signal" and isinstance(message.get("data"), dict):
            target = hub.find(link, str(message.get("to", "")))
            if target is None or target is peer:
                await send(peer, {"type": "error", "code": "peer_not_found", "message": "That participant left."})
                continue
            await send(target, {"type": "signal", "from": peer.peer_id, "data": message["data"]})
        else:
            await send(peer, {"type": "error", "code": "bad_message", "message": "Invalid message."})
