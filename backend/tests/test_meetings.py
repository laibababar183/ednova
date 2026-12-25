"""M-04 PoC: meetings API and WebSocket signaling (API-10, API-11, FR-013, FR-014, FR-016, TBD-04, NFR-05).

Offline: mongomock + Starlette TestClient WebSockets (no real WebRTC; browsers do the media part, IT-04).
"""

import asyncio
import json
from collections.abc import Iterator
from contextlib import contextmanager

import anyio
import pytest
from bson import ObjectId
from fastapi.testclient import TestClient
from pymongo.database import Database
from starlette.websockets import WebSocketDisconnect

from app.main import create_app
from app.services.signaling import CLOSE_CODES, MeetingHub, meeting_session
from tests.conftest import configured_settings, make_db, signup


def add_course(db: Database, user_id: str, name: str = "CS-401 Parallel Computing") -> str:
    """User ka active course."""
    return str(
        db.courses.insert_one(
            {"user_id": ObjectId(user_id), "gcr_course_id": f"gcr-{name}", "name": name, "status": "active"}
        ).inserted_id
    )


@contextmanager
def make_client(db: Database, **overrides) -> Iterator[TestClient]:
    """Meetings ke liye app. `with` ke andar saare WebSockets ek hi event loop par chalte hain, jaise uvicorn
    mein; is ke baghair TestClient har socket ka alag loop banata hai aur peers ke beech messages gum ho sakte hain.
    """
    with TestClient(create_app(configured_settings(**overrides), db=db)) as client:
        yield client


@pytest.fixture
def mdb() -> Database:
    """Har test ka apna mongomock database."""
    return make_db()


@pytest.fixture
def client(mdb: Database) -> Iterator[TestClient]:
    """Default settings wala client (ek event loop)."""
    with make_client(mdb) as client:
        yield client


def create_meeting(
    client: TestClient, user: dict, course_id: str, title: str | None = None, waiting_room: bool = False
):
    """API-10 call. Purane tests waiting room ke baghair (seedha join); waiting room tests True dete hain."""
    return client.post(
        f"/api/courses/{course_id}/meetings",
        json={"title": title, "waiting_room": waiting_room},
        headers=user["headers"],
    )


@pytest.fixture
def setup(client: TestClient, mdb: Database) -> dict:
    """Host (apne course ke saath), ek doosra student aur ek meeting."""
    host = signup(client, email="host@example.com", name="Host Ali")
    guest = signup(client, email="guest@example.com", name="Guest Sara")
    course_id = add_course(mdb, host["id"])
    meeting = create_meeting(client, host, course_id).json()
    return {"host": host, "guest": guest, "course_id": course_id, "meeting": meeting, "link": meeting["id"]}


@contextmanager
def connect(client: TestClient, link: str, token: str) -> Iterator:
    """Signaling socket kholta hai aur pehla auth message bhejta hai."""
    with client.websocket_connect(f"/ws/meetings/{link}") as socket:
        socket.send_json({"type": "auth", "token": token})
        yield socket


def expect_close(socket, code: str) -> dict:
    """Error message aur phir us ka close code check karta hai."""
    error = socket.receive_json()
    assert error["type"] == "error" and error["code"] == code
    with pytest.raises(WebSocketDisconnect) as closed:
        socket.receive_json()
    assert closed.value.code == CLOSE_CODES[code]
    return error


# ------------------------------------------------------------------ API-10 / FR-013


def test_create_meeting_gives_unique_unguessable_link_and_course(client: TestClient, mdb: Database, setup) -> None:
    meeting = setup["meeting"]
    assert len(meeting["id"]) >= 20
    assert meeting["share_url"] == f"http://localhost:3000/meetings/{meeting['id']}"
    assert meeting["course_id"] == setup["course_id"] and meeting["is_host"] is True
    assert meeting["status"] == "active" and meeting["title"] == "CS-401 Parallel Computing meeting"
    assert meeting["max_participants"] == 6
    second = create_meeting(client, setup["host"], setup["course_id"], "Lab 3 discussion").json()
    assert second["id"] != meeting["id"] and second["title"] == "Lab 3 discussion"
    doc = mdb.meetings.find_one({"link_token": meeting["id"]})
    assert doc["host_user_id"] == ObjectId(setup["host"]["id"]) and doc["participants"] == []
    assert "host_user_id" not in meeting and "_id" not in meeting


def test_create_meeting_only_on_own_course(client: TestClient, setup) -> None:
    assert create_meeting(client, setup["guest"], setup["course_id"]).status_code == 403
    assert create_meeting(client, setup["host"], "not-an-id").status_code == 404
    assert client.post(f"/api/courses/{setup['course_id']}/meetings", json={}).status_code == 401


def test_failed_creation_returns_no_link(client: TestClient, mdb: Database, setup) -> None:
    before = mdb.meetings.count_documents({})
    response = create_meeting(client, setup["host"], setup["course_id"], "x" * 200)
    assert response.status_code == 400 and "share_url" not in response.text and "x" * 50 not in response.text
    assert mdb.meetings.count_documents({}) == before


def test_creation_quota_returns_429_without_a_link(mdb: Database) -> None:
    with make_client(mdb, meeting_create_rate_per_minute=1) as client:
        host = signup(client, email="host@example.com")
        course_id = add_course(mdb, host["id"])
        assert create_meeting(client, host, course_id).status_code == 201
        response = create_meeting(client, host, course_id)
        assert response.status_code == 429 and "share_url" not in response.text
        assert mdb.meetings.count_documents({}) == 1


# ------------------------------------------------------------------ API-11 / FR-014


def test_valid_link_returns_meeting_for_any_signed_in_user(client: TestClient, setup) -> None:
    response = client.get(f"/api/meetings/{setup['link']}", headers=setup["guest"]["headers"])
    assert response.status_code == 200
    body = response.json()
    assert body["is_host"] is False and body["active_participants"] == []
    assert client.get(f"/api/meetings/{setup['link']}").status_code == 401


def test_invalid_and_ended_links_give_different_clear_errors(client: TestClient, mdb: Database, setup) -> None:
    bad = client.get("/api/meetings/not-a-real-link", headers=setup["guest"]["headers"])
    assert bad.status_code == 404 and bad.json()["error"] == "meeting_not_found"
    too_long = client.get(f"/api/meetings/{'a' * 100}", headers=setup["guest"]["headers"])
    assert too_long.status_code == 404
    mdb.meetings.update_one({"link_token": setup["link"]}, {"$set": {"status": "ended"}})
    gone = client.get(f"/api/meetings/{setup['link']}", headers=setup["guest"]["headers"])
    assert gone.status_code == 410 and gone.json()["error"] == "meeting_ended"
    assert gone.json()["message"] != bad.json()["message"]


def test_removed_user_cannot_open_the_meeting(client: TestClient, mdb: Database, setup) -> None:
    mdb.meetings.update_one(
        {"link_token": setup["link"]}, {"$push": {"removed_user_ids": ObjectId(setup["guest"]["id"])}}
    )
    response = client.get(f"/api/meetings/{setup['link']}", headers=setup["guest"]["headers"])
    assert response.status_code == 403 and response.json()["error"] == "meeting_removed"


# ------------------------------------------------------------------ ICE servers (TBD-04)


def test_ice_servers_default_to_stun_without_credentials(client: TestClient, setup) -> None:
    body = client.get(f"/api/meetings/{setup['link']}/ice-servers", headers=setup["guest"]["headers"]).json()
    assert body == {
        "ice_servers": [{"urls": ["stun:stun.l.google.com:19302"], "username": None, "credential": None}],
        "turn_configured": False,
    }


def test_turn_credentials_go_only_to_people_who_can_join(mdb: Database) -> None:
    turn = {"turn_urls": "turn:turn.example.com:3478,turns:turn.example.com:443", "turn_username": "u"}
    with make_client(mdb, turn_credential="c", **turn) as client:
        host = signup(client, email="host@example.com")
        link = create_meeting(client, host, add_course(mdb, host["id"])).json()["id"]
        body = client.get(f"/api/meetings/{link}/ice-servers", headers=host["headers"]).json()
        assert body["turn_configured"] is True
        assert body["ice_servers"][1] == {
            "urls": ["turn:turn.example.com:3478", "turns:turn.example.com:443"],
            "username": "u",
            "credential": "c",
        }
        assert client.get(f"/api/meetings/{link}/ice-servers").status_code == 401
        assert client.get("/api/meetings/wrong/ice-servers", headers=host["headers"]).status_code == 404
        mdb.meetings.update_one({"link_token": link}, {"$set": {"status": "ended"}})
        assert client.get(f"/api/meetings/{link}/ice-servers", headers=host["headers"]).status_code == 410


# ------------------------------------------------------------------ signaling socket (TBD-04, FR-014, FR-016)


def test_socket_needs_a_valid_token_first(client: TestClient, setup) -> None:
    with connect(client, setup["link"], "not-a-jwt") as socket:
        expect_close(socket, "unauthorized")
    with client.websocket_connect(f"/ws/meetings/{setup['link']}") as socket:
        socket.send_json({"type": "signal", "to": "x", "data": {}})
        expect_close(socket, "unauthorized")


@pytest.mark.parametrize(
    ("change", "code"),
    [("bad_link", "meeting_not_found"), ("ended", "meeting_ended"), ("removed", "meeting_removed")],
)
def test_socket_rejects_invalid_ended_or_removed(client: TestClient, mdb: Database, setup, change, code) -> None:
    link = setup["link"]
    if change == "bad_link":
        link = "no-such-meeting"
    elif change == "ended":
        mdb.meetings.update_one({"link_token": link}, {"$set": {"status": "ended"}})
    else:
        mdb.meetings.update_one({"link_token": link}, {"$push": {"removed_user_ids": ObjectId(setup["guest"]["id"])}})
    with connect(client, link, setup["guest"]["token"]) as socket:
        expect_close(socket, code)


def test_two_participants_exchange_offer_answer_and_ice(client: TestClient, mdb: Database, setup) -> None:
    with connect(client, setup["link"], setup["host"]["token"]) as host:
        welcome_host = host.receive_json()
        assert welcome_host["type"] == "welcome" and welcome_host["peers"] == []
        assert welcome_host["you"]["is_host"] is True and welcome_host["you"]["name"] == "Host Ali"

        with connect(client, setup["link"], setup["guest"]["token"]) as guest:
            welcome_guest = guest.receive_json()
            assert [p["name"] for p in welcome_guest["peers"]] == ["Host Ali"]
            joined = host.receive_json()
            assert joined == {"type": "peer_joined", "peer": welcome_guest["you"]}

            # new peer offers to the existing peer; the existing one answers
            offer = {"sdp": {"type": "offer", "sdp": "v=0 offer"}}
            guest.send_json({"type": "signal", "to": welcome_host["peer_id"], "data": offer})
            assert host.receive_json() == {"type": "signal", "from": welcome_guest["peer_id"], "data": offer}
            answer = {"sdp": {"type": "answer", "sdp": "v=0 answer"}}
            host.send_json({"type": "signal", "to": welcome_guest["peer_id"], "data": answer})
            assert guest.receive_json()["data"] == answer
            candidate = {"candidate": {"candidate": "candidate:1 1 udp 1 10.0.0.1 5000 typ host"}}
            host.send_json({"type": "signal", "to": welcome_guest["peer_id"], "data": candidate})
            assert guest.receive_json()["data"] == candidate

            api = client.get(f"/api/meetings/{setup['link']}", headers=setup["guest"]["headers"]).json()
            assert sorted(p["name"] for p in api["active_participants"]) == ["Guest Sara", "Host Ali"]

        left = host.receive_json()
        assert left == {"type": "peer_left", "peer_id": welcome_guest["peer_id"]}

    doc = mdb.meetings.find_one({"link_token": setup["link"]})
    assert doc["started_at"] is not None
    records = {p["name"]: p for p in doc["participants"]}
    assert set(records) == {"Host Ali", "Guest Sara"}
    assert records["Guest Sara"]["user_id"] == ObjectId(setup["guest"]["id"])
    assert all(p["joined_at"] and p["left_at"] for p in doc["participants"])


def test_signals_never_cross_into_another_meeting(client: TestClient, setup) -> None:
    other_link = create_meeting(client, setup["host"], setup["course_id"]).json()["id"]
    with connect(client, setup["link"], setup["host"]["token"]) as a:
        a.receive_json()
        with connect(client, other_link, setup["guest"]["token"]) as b:
            b_peer = b.receive_json()["peer_id"]
            a.send_json({"type": "signal", "to": b_peer, "data": {"sdp": {}}})
            assert a.receive_json()["code"] == "peer_not_found"
            a.send_json({"type": "ping"})
            assert a.receive_json() == {"type": "pong"}


def test_bad_messages_get_an_error_but_keep_the_connection(client: TestClient, setup) -> None:
    with connect(client, setup["link"], setup["host"]["token"]) as socket:
        me = socket.receive_json()["peer_id"]
        socket.send_text("not json")
        assert socket.receive_json()["code"] == "bad_message"
        socket.send_json({"type": "shout"})
        assert socket.receive_json()["code"] == "bad_message"
        socket.send_json({"type": "signal", "to": me, "data": {}})
        assert socket.receive_json()["code"] == "peer_not_found"
        socket.send_text("x" * 70_000)
        assert socket.receive_json()["code"] == "message_too_large"
        socket.send_json({"type": "ping"})
        assert socket.receive_json() == {"type": "pong"}


def test_room_is_full_after_max_participants(mdb: Database) -> None:
    with make_client(mdb, meeting_max_participants=2) as client:
        users = [signup(client, email=f"s{i}@example.com", name=f"S{i}") for i in range(3)]
        link = create_meeting(client, users[0], add_course(mdb, users[0]["id"])).json()["id"]
        with connect(client, link, users[0]["token"]) as first:
            first.receive_json()
            with connect(client, link, users[1]["token"]) as second:
                second.receive_json()
                with connect(client, link, users[2]["token"]) as third:
                    assert (
                        expect_close(third, "meeting_full")["message"]
                        == "This meeting is full. Please try again later."
                    )


def test_same_user_in_a_new_tab_replaces_the_old_connection(client: TestClient, setup) -> None:
    with connect(client, setup["link"], setup["host"]["token"]) as host:
        host.receive_json()
        with connect(client, setup["link"], setup["guest"]["token"]) as old:
            old_peer = old.receive_json()["peer_id"]
            host.receive_json()  # peer_joined (old tab)
            with connect(client, setup["link"], setup["guest"]["token"]) as new:
                welcome = new.receive_json()
                assert [p["name"] for p in welcome["peers"]] == ["Host Ali"]
                expect_close(old, "replaced")
                assert host.receive_json() == {"type": "peer_left", "peer_id": old_peer}
                assert host.receive_json()["type"] == "peer_joined"


def test_deleting_data_removes_hosted_meetings_and_participant_records(
    client: TestClient, mdb: Database, setup
) -> None:
    other = create_meeting(client, setup["host"], setup["course_id"]).json()["id"]
    guest_course = add_course(mdb, setup["guest"]["id"], name="Guest course")
    guest_meeting = create_meeting(client, setup["guest"], guest_course).json()["id"]
    with connect(client, guest_meeting, setup["host"]["token"]) as host:
        host.receive_json()
    response = client.request(
        "DELETE",
        "/api/account/data",
        json={"action": "delete_data", "confirm": "delete_data"},
        headers=setup["host"]["headers"],
    )
    assert response.status_code == 200 and "meetings" in response.json()["deleted"]
    assert mdb.meetings.count_documents({"link_token": {"$in": [setup["link"], other]}}) == 0
    assert mdb.meetings.find_one({"link_token": guest_meeting})["participants"] == []


class BlockingSocket:
    """Fake WebSocket: auth deta hai, phir hamesha intezar (jaise chup baitha participant)."""

    def __init__(self, token: str) -> None:
        """Pehla message auth hoga."""
        self.token = token
        self.sent: list[dict] = []
        self.auth_sent = False

    async def accept(self) -> None:
        """Kuch nahi."""

    async def receive_text(self) -> str:
        """Pehli dafa auth, phir kabhi khatam na hone wala intezar."""
        if not self.auth_sent:
            self.auth_sent = True
            return json.dumps({"type": "auth", "token": self.token})
        await asyncio.Event().wait()
        return ""

    async def send_json(self, message: dict) -> None:
        """Bheje gaye messages yaad rakhta hai."""
        self.sent.append(message)

    async def close(self, code: int = 1000) -> None:
        """Kuch nahi."""


async def run_cancellable(scopes: list, *args) -> None:
    """Session ko apne anyio CancelScope mein chalata hai (Starlette/uvicorn jaisa level-triggered cancel)."""
    with anyio.CancelScope() as scope:
        scopes.append(scope)
        await meeting_session(*args)


def test_cancelled_session_still_leaves_the_room_and_saves_left_at(mdb: Database, setup) -> None:
    """Regression: server shutdown / cancel par bhi peer room se nikle (warna jagah gherta) aur left_at save ho."""
    settings = configured_settings()
    hub = MeetingHub()
    host_socket, guest_socket = BlockingSocket(setup["host"]["token"]), BlockingSocket(setup["guest"]["token"])

    async def scenario() -> None:
        host_scope, guest_scope = [], []
        async with anyio.create_task_group() as tg:
            tg.start_soon(run_cancellable, host_scope, host_socket, setup["link"], settings, mdb, hub)
            while not hub.peers(setup["link"]):
                await anyio.sleep(0.01)
            tg.start_soon(run_cancellable, guest_scope, guest_socket, setup["link"], settings, mdb, hub)
            while not any(m.get("type") == "welcome" for m in guest_socket.sent):
                await anyio.sleep(0.01)
            guest_scope[0].cancel()
            while len(hub.peers(setup["link"])) > 1:
                await anyio.sleep(0.01)
            assert [p.name for p in hub.peers(setup["link"])] == ["Host Ali"]
            host_scope[0].cancel()

    anyio.run(scenario)
    assert hub.rooms == {}
    assert any(m.get("type") == "peer_left" for m in host_socket.sent)
    doc = mdb.meetings.find_one({"link_token": setup["link"]})
    assert len(doc["participants"]) == 2 and all(p["left_at"] for p in doc["participants"])


def test_cancel_while_joining_leaves_no_ghost_in_the_room(mdb: Database, setup) -> None:
    """Regression: room mein daalne ke foran baad (record se pehle) cancel ho to bhi jagah khali ho jaye."""
    settings = configured_settings()
    hub = MeetingHub()
    socket = BlockingSocket(setup["guest"]["token"])

    async def scenario() -> None:
        scopes = []
        async with anyio.create_task_group() as tg:
            tg.start_soon(run_cancellable, scopes, socket, setup["link"], settings, mdb, hub)
            while not hub.peers(setup["link"]):
                await anyio.sleep(0)
            scopes[0].cancel()

    anyio.run(scenario)
    assert hub.rooms == {}
    assert all(p["left_at"] for p in mdb.meetings.find_one({"link_token": setup["link"]})["participants"])


# ------------------------------------------------------------------ FR-017 host controls (API-12, BR-06, UT-07)


def end_url(link: str) -> str:
    """API-12 path."""
    return f"/api/meetings/{link}/end"


def action_url(link: str, user_id: str, action: str) -> str:
    """FR-017 remove / mute path."""
    return f"/api/meetings/{link}/participants/{user_id}/{action}"


def nothing_else_queued(socket) -> None:
    """Ping ka jawab foran pong ho to socket par koi aur message pehle se nahi para (jaise peer_left)."""
    socket.send_json({"type": "ping"})
    assert socket.receive_json() == {"type": "pong"}


def test_host_ends_the_meeting_for_everyone(client: TestClient, mdb: Database, setup) -> None:
    link = setup["link"]
    with connect(client, link, setup["host"]["token"]) as host:
        host.receive_json()
        with connect(client, link, setup["guest"]["token"]) as guest:
            guest.receive_json()
            host.receive_json()  # peer_joined

            response = client.post(end_url(link), headers=setup["host"]["headers"])
            assert response.status_code == 200
            body = response.json()
            assert body["status"] == "ended" and body["ended_at"] and body["active_participants"] == []

            # dono ko saaf wajah aur 4410
            for socket in (guest, host):
                error = expect_close(socket, "meeting_ended")
                assert error["message"] == "The host ended this meeting."

    # link ab 410: API aur naya join dono
    assert client.get(f"/api/meetings/{link}", headers=setup["guest"]["headers"]).status_code == 410
    with connect(client, link, setup["guest"]["token"]) as late:
        expect_close(late, "meeting_ended")
    doc = mdb.meetings.find_one({"link_token": link})
    assert doc["status"] == "ended" and doc["ended_at"] is not None
    assert len(doc["participants"]) == 2 and all(p["left_at"] for p in doc["participants"])
    # dobara end: pehle hi khatam (410)
    assert client.post(end_url(link), headers=setup["host"]["headers"]).status_code == 410


def test_only_the_host_can_end_the_meeting(client: TestClient, mdb: Database, setup) -> None:
    """UT-07: non-host ki end request inkaar (403); doosri meeting ka host bhi nahi."""
    link = setup["link"]
    denied = client.post(end_url(link), headers=setup["guest"]["headers"])
    assert denied.status_code == 403 and denied.json()["error"] == "not_meeting_host"
    other_host = signup(client, email="other.host@example.com", name="Other Host")
    create_meeting(client, other_host, add_course(mdb, other_host["id"], "CS-310"))
    assert client.post(end_url(link), headers=other_host["headers"]).status_code == 403
    assert client.post(end_url(link)).status_code == 401
    assert client.post(end_url("not-a-real-link"), headers=setup["host"]["headers"]).status_code == 404
    assert mdb.meetings.find_one({"link_token": link})["status"] == "active"


def test_host_removes_a_participant_and_everyone_drops_them(client: TestClient, mdb: Database, setup) -> None:
    link = setup["link"]
    third = signup(client, email="third@example.com", name="Bilal")
    with connect(client, link, setup["host"]["token"]) as host:
        host.receive_json()
        with connect(client, link, setup["guest"]["token"]) as guest:
            guest_peer = guest.receive_json()["peer_id"]
            host.receive_json()
            with connect(client, link, third["token"]) as bilal:
                bilal.receive_json()
                host.receive_json()
                guest.receive_json()  # peer_joined (Bilal)

                response = client.post(
                    action_url(link, setup["guest"]["id"], "remove"), headers=setup["host"]["headers"]
                )
                assert response.status_code == 200
                assert response.json() == {"user_id": setup["guest"]["id"], "action": "removed"}

                event = {"type": "peer_removed", "peer_id": guest_peer}
                assert host.receive_json() == event
                assert bilal.receive_json() == event
                # hataya gaya user bhi event paata hai, phir 4403 se band
                assert guest.receive_json() == event
                error = expect_close(guest, "meeting_removed")
                assert error["message"] == "The host removed you from this meeting."
                # baqi logon ko alag se peer_left nahi aata
                nothing_else_queued(host)
                nothing_else_queued(bilal)
                api = client.get(f"/api/meetings/{link}", headers=setup["host"]["headers"]).json()
                assert sorted(p["name"] for p in api["active_participants"]) == ["Bilal", "Host Ali"]

            # isi link se wapas nahi aa sakta
            with connect(client, link, setup["guest"]["token"]) as again:
                expect_close(again, "meeting_removed")
    assert client.get(f"/api/meetings/{link}", headers=setup["guest"]["headers"]).status_code == 403
    doc = mdb.meetings.find_one({"link_token": link})
    assert doc["removed_user_ids"] == [ObjectId(setup["guest"]["id"])]
    assert doc["status"] == "active"


def test_host_mutes_a_participant_only_that_person_is_told(client: TestClient, setup) -> None:
    link = setup["link"]
    with connect(client, link, setup["host"]["token"]) as host:
        host.receive_json()
        with connect(client, link, setup["guest"]["token"]) as guest:
            guest.receive_json()
            host.receive_json()
            response = client.post(action_url(link, setup["guest"]["id"], "mute"), headers=setup["host"]["headers"])
            assert response.status_code == 200
            assert response.json() == {"user_id": setup["guest"]["id"], "action": "muted"}
            assert guest.receive_json() == {"type": "muted_by_host"}
            nothing_else_queued(host)
            nothing_else_queued(guest)


@pytest.mark.parametrize("action", ["remove", "mute"])
def test_remove_and_mute_are_host_only_and_checked(client: TestClient, mdb: Database, setup, action: str) -> None:
    """BR-06: non-host 403; host khud par 400; jo meeting mein nahi us par 404; doosri meeting ka host 403."""
    link = setup["link"]
    absent = signup(client, email="absent@example.com", name="Not Here")
    with connect(client, link, setup["host"]["token"]) as host:
        host.receive_json()
        with connect(client, link, setup["guest"]["token"]) as guest:
            guest.receive_json()
            host.receive_json()
            denied = client.post(action_url(link, setup["host"]["id"], action), headers=setup["guest"]["headers"])
            assert denied.status_code == 403 and denied.json()["error"] == "not_meeting_host"
            other = signup(client, email="other.host@example.com", name="Other Host")
            create_meeting(client, other, add_course(mdb, other["id"], "CS-310"))
            assert (
                client.post(action_url(link, setup["guest"]["id"], action), headers=other["headers"]).status_code == 403
            )
            self_target = client.post(action_url(link, setup["host"]["id"], action), headers=setup["host"]["headers"])
            assert self_target.status_code == 400 and self_target.json()["error"] == "invalid_target"
            for user_id in (absent["id"], "not-an-id"):
                missing = client.post(action_url(link, user_id, action), headers=setup["host"]["headers"])
                assert missing.status_code == 404 and missing.json()["error"] == "participant_not_found"
            assert client.post(action_url(link, setup["guest"]["id"], action)).status_code == 401
            # kuch nahi hua: dono ab bhi andar, koi message nahi
            nothing_else_queued(guest)
            nothing_else_queued(host)
    assert mdb.meetings.find_one({"link_token": link})["removed_user_ids"] == []


def test_host_actions_on_an_ended_meeting_give_410(client: TestClient, setup) -> None:
    link = setup["link"]
    assert client.post(end_url(link), headers=setup["host"]["headers"]).status_code == 200
    for action in ("remove", "mute"):
        response = client.post(action_url(link, setup["guest"]["id"], action), headers=setup["host"]["headers"])
        assert response.status_code == 410


def test_hub_refuses_joins_racing_with_end_or_remove() -> None:
    """DB check aur room join ke beech meeting khatam ho ya user hataya jaye to bhi andar na aa sake."""
    from app.services.signaling import JoinRefused, Peer

    async def scenario() -> None:
        hub = MeetingHub()
        alice, bob = ObjectId(), ObjectId()
        await hub.join("room-a", Peer(websocket=None, user_id=alice, name="A", is_host=True), 6)
        target, remaining = await hub.remove_user("room-a", bob)
        assert target is None and [p.user_id for p in remaining] == [alice]
        with pytest.raises(JoinRefused) as refused:
            await hub.join("room-a", Peer(websocket=None, user_id=bob, name="B", is_host=False), 6)
        assert refused.value.code == "meeting_removed"
        # doosri meeting par asar nahi
        await hub.join("room-b", Peer(websocket=None, user_id=bob, name="B", is_host=False), 6)

        peers = await hub.end_room("room-a")
        assert [p.user_id for p in peers] == [alice] and hub.peers("room-a") == []
        with pytest.raises(JoinRefused) as refused:
            await hub.join("room-a", Peer(websocket=None, user_id=alice, name="A", is_host=True), 6)
        assert refused.value.code == "meeting_ended"

    asyncio.run(scenario())


# ------------------------------------------------------------------ Waiting room (user-approved addition)


@pytest.fixture
def wsetup(client: TestClient, mdb: Database) -> dict:
    """Waiting room wali meeting: host, guest (intezar karega) aur ek teesra student."""
    host = signup(client, email="host@example.com", name="Host Ali")
    guest = signup(client, email="guest@example.com", name="Guest Sara")
    third = signup(client, email="third@example.com", name="Bilal")
    for user, name in ((host, "Host Ali"), (guest, "Guest Sara"), (third, "Bilal")):
        user["name"] = name
    course_id = add_course(mdb, host["id"])
    meeting = create_meeting(client, host, course_id, waiting_room=True).json()
    return {"host": host, "guest": guest, "third": third, "link": meeting["id"], "meeting": meeting}


def waiting_url(link: str, user_id: str, action: str) -> str:
    """Admit / deny path."""
    return f"/api/meetings/{link}/waiting/{user_id}/{action}"


def waiting_list(*users: dict) -> dict:
    """Host ko jane wali list ka expected message."""
    return {"type": "waiting_list", "waiting": [{"user_id": u["id"], "name": u["name"]} for u in users]}


def admit_and_enter(socket) -> dict:
    """Admit ke baad client "ready" bhejta hai aur welcome milta hai."""
    assert socket.receive_json() == {"type": "admitted"}
    socket.send_json({"type": "ready"})
    welcome = socket.receive_json()
    assert welcome["type"] == "welcome"
    return welcome


def recorded_ids(mdb: Database, link: str) -> list[str]:
    """Participants record mein kin ke user ids hain."""
    return [str(p["user_id"]) for p in mdb.meetings.find_one({"link_token": link})["participants"]]


def test_create_meeting_has_waiting_room_on_by_default(client: TestClient, mdb: Database, setup) -> None:
    response = client.post(
        f"/api/courses/{setup['course_id']}/meetings", json={}, headers=setup["host"]["headers"]
    ).json()
    assert response["waiting_room"] is True and response["needs_admission"] is False
    doc = mdb.meetings.find_one({"link_token": response["id"]})
    assert doc["waiting_room"] is True and doc["admitted_user_ids"] == []
    assert setup["meeting"]["waiting_room"] is False


def test_waiting_user_gets_no_participant_list_but_host_does(client: TestClient, wsetup) -> None:
    with connect(client, wsetup["link"], wsetup["host"]["token"]) as host:
        host.receive_json()
        guest_view = client.get(f"/api/meetings/{wsetup['link']}", headers=wsetup["guest"]["headers"]).json()
        assert guest_view["needs_admission"] is True and guest_view["active_participants"] == []
        host_view = client.get(f"/api/meetings/{wsetup['link']}", headers=wsetup["host"]["headers"]).json()
        assert [p["name"] for p in host_view["active_participants"]] == ["Host Ali"]


def test_waiting_user_gets_no_turn_credentials_until_admitted(mdb: Database) -> None:
    turn = {"turn_urls": "turn:turn.example.com:3478", "turn_username": "u", "turn_credential": "secret-c"}
    with make_client(mdb, **turn) as client:
        host = signup(client, email="host@example.com", name="Host Ali")
        guest = signup(client, email="guest@example.com", name="Guest Sara")
        link = create_meeting(client, host, add_course(mdb, host["id"]), waiting_room=True).json()["id"]
        refused = client.get(f"/api/meetings/{link}/ice-servers", headers=guest["headers"])
        assert refused.status_code == 403 and refused.json()["error"] == "waiting_for_host"
        assert "secret-c" not in refused.text and "turn.example.com" not in refused.text
        assert client.get(f"/api/meetings/{link}/ice-servers", headers=host["headers"]).status_code == 200
        with connect(client, link, host["token"]) as host_ws:
            host_ws.receive_json()
            with connect(client, link, guest["token"]) as guest_ws:
                assert guest_ws.receive_json() == {"type": "waiting"}
                host_ws.receive_json()  # waiting_list
                assert client.post(waiting_url(link, guest["id"], "admit"), headers=host["headers"]).status_code == 200
                assert guest_ws.receive_json() == {"type": "admitted"}
                body = client.get(f"/api/meetings/{link}/ice-servers", headers=guest["headers"]).json()
                assert body["ice_servers"][1]["credential"] == "secret-c"


def test_waiting_user_sees_and_sends_no_signals_and_is_not_recorded(client: TestClient, mdb: Database, wsetup) -> None:
    link = wsetup["link"]
    with connect(client, link, wsetup["host"]["token"]) as host:
        host.receive_json()
        with connect(client, link, wsetup["guest"]["token"]) as guest:
            assert guest.receive_json() == {"type": "waiting"}
            assert host.receive_json() == waiting_list(wsetup["guest"])
            # third ko host admit karta hai; guest ko na peer_joined milta hai na koi signal
            with connect(client, link, wsetup["third"]["token"]) as third:
                assert third.receive_json() == {"type": "waiting"}
                assert host.receive_json() == waiting_list(wsetup["guest"], wsetup["third"])
                client.post(waiting_url(link, wsetup["third"]["id"], "admit"), headers=wsetup["host"]["headers"])
                assert host.receive_json() == waiting_list(wsetup["guest"])
                third_welcome = admit_and_enter(third)
                assert [p["name"] for p in third_welcome["peers"]] == ["Host Ali"]
                assert host.receive_json()["type"] == "peer_joined"
                host_id = third_welcome["peers"][0]["peer_id"]
                third.send_json({"type": "signal", "to": host_id, "data": {"chat": "hello"}})
                assert host.receive_json()["type"] == "signal"
                # guest ka signal relay nahi hota
                guest.send_json({"type": "signal", "to": host_id, "data": {"chat": "sneak"}})
                error = guest.receive_json()
                assert error == {"type": "error", "code": "not_admitted", "message": "Wait until the host lets you in."}
                nothing_else_queued(guest)
                nothing_else_queued(host)
                active = client.get(f"/api/meetings/{link}", headers=wsetup["host"]["headers"]).json()
                assert sorted(p["name"] for p in active["active_participants"]) == ["Bilal", "Host Ali"]
            assert host.receive_json()["type"] == "peer_left"  # third chala gaya
            assert wsetup["guest"]["id"] not in recorded_ids(mdb, link)
            assert wsetup["third"]["id"] in recorded_ids(mdb, link)
        assert host.receive_json() == waiting_list()  # guest chala gaya
    assert wsetup["guest"]["id"] not in recorded_ids(mdb, link)


def test_host_admits_and_the_user_joins_and_later_rejoins_without_waiting(
    client: TestClient, mdb: Database, wsetup
) -> None:
    link = wsetup["link"]
    with connect(client, link, wsetup["host"]["token"]) as host:
        host.receive_json()
        with connect(client, link, wsetup["guest"]["token"]) as guest:
            guest.receive_json()
            host.receive_json()
            response = client.post(waiting_url(link, wsetup["guest"]["id"], "admit"), headers=wsetup["host"]["headers"])
            assert response.json() == {"user_id": wsetup["guest"]["id"], "action": "admitted"}
            assert host.receive_json() == waiting_list()
            welcome = admit_and_enter(guest)
            assert host.receive_json() == {"type": "peer_joined", "peer": welcome["you"]}
            assert wsetup["guest"]["id"] in recorded_ids(mdb, link)
        host.receive_json()  # peer_left
        with connect(client, link, wsetup["guest"]["token"]) as again:
            assert again.receive_json()["type"] == "welcome"  # dobara intezar nahi
    doc = mdb.meetings.find_one({"link_token": link})
    assert doc["admitted_user_ids"] == [ObjectId(wsetup["guest"]["id"])]


def test_deny_closes_the_waiting_socket_and_the_user_may_ask_again(client: TestClient, mdb: Database, wsetup) -> None:
    link = wsetup["link"]
    with connect(client, link, wsetup["host"]["token"]) as host:
        host.receive_json()
        with connect(client, link, wsetup["guest"]["token"]) as guest:
            guest.receive_json()
            host.receive_json()
            response = client.post(waiting_url(link, wsetup["guest"]["id"], "deny"), headers=wsetup["host"]["headers"])
            assert response.json() == {"user_id": wsetup["guest"]["id"], "action": "denied"}
            assert expect_close(guest, "admission_denied")["message"] == "The host didn't let you in."
            assert host.receive_json() == waiting_list()
        with connect(client, link, wsetup["guest"]["token"]) as again:
            assert again.receive_json() == {"type": "waiting"}
            assert host.receive_json() == waiting_list(wsetup["guest"])
    assert wsetup["guest"]["id"] not in recorded_ids(mdb, link)
    assert mdb.meetings.find_one({"link_token": link})["admitted_user_ids"] == []


def test_host_who_joins_later_gets_the_waiting_list(client: TestClient, wsetup) -> None:
    with connect(client, wsetup["link"], wsetup["guest"]["token"]) as guest:
        assert guest.receive_json() == {"type": "waiting"}
        with connect(client, wsetup["link"], wsetup["host"]["token"]) as host:
            welcome = host.receive_json()
            assert welcome["type"] == "welcome" and welcome["peers"] == []
            assert host.receive_json() == waiting_list(wsetup["guest"])


@pytest.mark.parametrize("action", ["admit", "deny"])
def test_admit_and_deny_are_host_only_and_checked(client: TestClient, wsetup, action: str) -> None:
    link, guest = wsetup["link"], wsetup["guest"]
    with connect(client, link, guest["token"]) as waiting:
        waiting.receive_json()
        url = waiting_url(link, guest["id"], action)
        refused = client.post(url, headers=wsetup["third"]["headers"])
        assert refused.status_code == 403 and refused.json()["error"] == "not_meeting_host"
        assert client.post(url).status_code == 401
        missing = client.post(waiting_url(link, wsetup["third"]["id"], action), headers=wsetup["host"]["headers"])
        assert missing.status_code == 404 and missing.json()["error"] == "waiting_not_found"
        assert (
            client.post(waiting_url("wrong", guest["id"], action), headers=wsetup["host"]["headers"]).status_code == 404
        )
        nothing_else_queued(waiting)  # abhi bhi intezar mein
        assert client.post(end_url(link), headers=wsetup["host"]["headers"]).status_code == 200
        expect_close(waiting, "meeting_ended")  # end par intezar walon ka socket bhi band
        assert client.post(url, headers=wsetup["host"]["headers"]).status_code == 410


def test_toggle_is_host_only(client: TestClient, wsetup) -> None:
    url = f"/api/meetings/{wsetup['link']}/waiting-room"
    refused = client.post(url, json={"enabled": False}, headers=wsetup["guest"]["headers"])
    assert refused.status_code == 403 and refused.json()["error"] == "not_meeting_host"
    assert client.post(url, json={"enabled": False}).status_code == 401
    assert client.post(url, json={"enabled": "maybe"}, headers=wsetup["host"]["headers"]).status_code == 400


def test_admit_into_a_full_room_gives_409_and_toggle_off_admits_while_there_is_room(mdb: Database) -> None:
    with make_client(mdb, meeting_max_participants=2) as client:
        host, a, b, c = (signup(client, email=f"u{i}@example.com", name=f"U{i}") for i in range(4))
        link = create_meeting(client, host, add_course(mdb, host["id"]), waiting_room=True).json()["id"]
        with connect(client, link, host["token"]) as host_ws, connect(client, link, a["token"]) as a_ws:
            host_ws.receive_json()
            a_ws.receive_json()
            host_ws.receive_json()
            with connect(client, link, b["token"]) as b_ws, connect(client, link, c["token"]) as c_ws:
                b_ws.receive_json()
                c_ws.receive_json()
                host_ws.receive_json()
                host_ws.receive_json()
                client.post(waiting_url(link, a["id"], "admit"), headers=host["headers"])
                host_ws.receive_json()
                admit_and_enter(a_ws)
                host_ws.receive_json()  # peer_joined (a)
                full = client.post(waiting_url(link, b["id"], "admit"), headers=host["headers"])
                assert full.status_code == 409 and full.json()["error"] == "meeting_full"
                nothing_else_queued(b_ws)
                # room bhara hai: toggle off se koi andar nahi aata, sab intezar mein rehte hain
                off = client.post(
                    f"/api/meetings/{link}/waiting-room", json={"enabled": False}, headers=host["headers"]
                )
                assert off.json() == {"waiting_room": False, "admitted": 0}
                nothing_else_queued(b_ws)
                nothing_else_queued(c_ws)
            assert mdb.meetings.find_one({"link_token": link})["waiting_room"] is False


def test_toggle_off_lets_waiting_people_in_and_new_people_join_directly(
    client: TestClient, mdb: Database, wsetup
) -> None:
    link, headers = wsetup["link"], wsetup["host"]["headers"]
    with connect(client, link, wsetup["host"]["token"]) as host:
        host.receive_json()
        with connect(client, link, wsetup["guest"]["token"]) as guest:
            guest.receive_json()
            host.receive_json()
            off = client.post(f"/api/meetings/{link}/waiting-room", json={"enabled": False}, headers=headers)
            assert off.json() == {"waiting_room": False, "admitted": 1}
            assert host.receive_json() == waiting_list()
            admit_and_enter(guest)
            host.receive_json()  # peer_joined
            with connect(client, link, wsetup["third"]["token"]) as third:
                assert third.receive_json()["type"] == "welcome"  # waiting room off: seedha andar
                host.receive_json()
                guest.receive_json()
                # dobara on: jo andar hain wo refresh par intezar nahi karte
                on = client.post(f"/api/meetings/{link}/waiting-room", json={"enabled": True}, headers=headers)
                assert on.json() == {"waiting_room": True, "admitted": 0}
    doc = mdb.meetings.find_one({"link_token": link})
    assert set(doc["admitted_user_ids"]) == {ObjectId(wsetup["guest"]["id"]), ObjectId(wsetup["third"]["id"])}
    view = client.get(f"/api/meetings/{link}", headers=wsetup["third"]["headers"]).json()
    assert view["waiting_room"] is True and view["needs_admission"] is False


def test_removed_user_cannot_wait_again(client: TestClient, wsetup) -> None:
    link = wsetup["link"]
    with connect(client, link, wsetup["host"]["token"]) as host:
        host.receive_json()
        with connect(client, link, wsetup["guest"]["token"]) as guest:
            guest.receive_json()
            host.receive_json()
            client.post(waiting_url(link, wsetup["guest"]["id"], "admit"), headers=wsetup["host"]["headers"])
            host.receive_json()
            admit_and_enter(guest)
            host.receive_json()
            client.post(action_url(link, wsetup["guest"]["id"], "remove"), headers=wsetup["host"]["headers"])
        with connect(client, link, wsetup["guest"]["token"]) as again:
            expect_close(again, "meeting_removed")


def test_admitted_user_who_never_says_ready_is_closed(
    client: TestClient, wsetup, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.services.signaling.READY_TIMEOUT_SECONDS", 0.2)
    with connect(client, wsetup["link"], wsetup["host"]["token"]) as host:
        host.receive_json()
        with connect(client, wsetup["link"], wsetup["guest"]["token"]) as guest:
            guest.receive_json()
            host.receive_json()
            client.post(waiting_url(wsetup["link"], wsetup["guest"]["id"], "admit"), headers=wsetup["host"]["headers"])
            assert host.receive_json() == waiting_list()
            assert guest.receive_json() == {"type": "admitted"}
            expect_close(guest, "bad_message")
        nothing_else_queued(host)  # koi peer_joined nahi


def test_deleting_data_removes_the_user_from_admitted_lists(client: TestClient, mdb: Database, wsetup) -> None:
    link = wsetup["link"]
    mdb.meetings.update_one({"link_token": link}, {"$set": {"admitted_user_ids": [ObjectId(wsetup["guest"]["id"])]}})
    response = client.request(
        "DELETE",
        "/api/account/data",
        json={"action": "delete_data", "confirm": "delete_data"},
        headers=wsetup["guest"]["headers"],
    )
    assert response.status_code == 200
    assert mdb.meetings.find_one({"link_token": link})["admitted_user_ids"] == []
