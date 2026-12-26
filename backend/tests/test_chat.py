"""M-01 step 2: course chat API (API-06, API-07, FR-006, FR-007, UC-04, Algorithm 1, BR-04, UT-03, UT-04, NFR-05).

Offline: mongomock, FakeVectorStore (word-overlap search per namespace) and FakeLLM.
"""

import pytest
from bson import ObjectId
from fastapi.testclient import TestClient
from pymongo.database import Database

from app.ai import rag
from app.core.config import Settings
from app.core.db import utcnow
from app.integrations.llm import LLMError, get_optional_llm
from app.integrations.vector_store import VectorStoreError, course_namespace, get_optional_vector_store
from app.main import create_app
from tests.conftest import configured_settings, signup
from tests.fakes import FakeLLM, FakeVectorStore


def add_course(db: Database, user_id: str, name: str = "SE-301 Software Architecture") -> str:
    """User ka active, synced course banata hai aur us ki id deta hai."""
    return str(
        db.courses.insert_one(
            {
                "user_id": ObjectId(user_id),
                "gcr_course_id": f"gcr-{name}",
                "name": name,
                "status": "active",
                "sync_status": "success",
                "last_synced_at": utcnow(),
            }
        ).inserted_id
    )


def rewrite_calls(llm: FakeLLM) -> list[dict]:
    """Algorithm 1 addition: search-only rewrite wali LLM calls."""
    return [c for c in llm.calls if "search query" in c["system"]]


def answer_calls(llm: FakeLLM) -> list[dict]:
    """Jawab likhne wali LLM calls (BR-04: threshold paar na ho to ye kabhi nahi hoti)."""
    return [c for c in llm.calls if "search query" not in c["system"]]


def ask(client: TestClient, headers: dict, course_id: str, question: str, session_id: str | None = None):
    """API-06 call."""
    body = {"question": question, **({"session_id": session_id} if session_id else {})}
    return client.post(f"/api/courses/{course_id}/chat", json=body, headers=headers)


@pytest.fixture
def student(app_client: TestClient, db: Database, fake_store: FakeVectorStore) -> dict:
    """Signed-in student, ek course jis mein MVC aur layering ka material indexed hai."""
    user = signup(app_client)
    course_id = add_course(db, user["id"])
    fake_store.add_chunks(
        course_namespace(course_id),
        [
            ("Lecture 3 MVC", "MVC pattern separates model view and controller responsibilities"),
            ("Lecture 4 Layers", "Layered architecture drawbacks include performance overhead between layers"),
        ],
        source_type="material",
        link="https://classroom.example.com/m1",
    )
    return {**user, "course_id": course_id}


# ---------------------------------------------------------------- Algorithm 1 happy path (FR-006, UC-04)


def test_answer_is_grounded_with_sources_and_saved(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, fake_store: FakeVectorStore, student: dict
) -> None:
    """UC-04: jawab course excerpts se, sources [n] ke saath, aur history mein save."""
    fake_llm.replies = ["MVC separates responsibilities [1]."]
    response = ask(app_client, student["headers"], student["course_id"], "What does the MVC pattern separate?")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "answered"
    assert body["answer"] == "MVC separates responsibilities [1]."
    assert body["sources"][0]["title"] == "Lecture 3 MVC" and body["sources"][0]["index"] == 1
    assert body["sources"][0]["cited"] is True
    assert body["sources"][0]["link"] == "https://classroom.example.com/m1"
    assert body["sync_status"] == "success" and body["last_synced_at"]

    prompt = fake_llm.prompt_text()
    assert "SE-301 Software Architecture" in prompt
    assert "MVC pattern separates model view and controller" in prompt
    assert "Question: What does the MVC pattern separate?" in prompt

    messages = list(db.chat_messages.find({"session_id": ObjectId(body["session_id"])}).sort("created_at", 1))
    assert [m["role"] for m in messages] == ["user", "assistant"]
    assert str(messages[1]["_id"]) == body["answer_message_id"]
    assert messages[1]["sources"][0]["title"] == "Lecture 3 MVC"
    session = db.chat_sessions.find_one({"_id": ObjectId(body["session_id"])})
    assert session["title"] == "What does the MVC pattern separate?" and session["message_count"] == 2


def test_uncited_sources_are_marked(app_client: TestClient, fake_llm: FakeLLM, student: dict) -> None:
    """Jo source jawab ne [n] se use nahi kiya wo cited=False."""
    fake_llm.replies = ["Answer without citations."]
    body = ask(app_client, student["headers"], student["course_id"], "model view controller layers").json()
    assert body["sources"] and all(s["cited"] is False for s in body["sources"])


# ---------------------------------------------------------------- BR-04 limitation response (UC-04 4a)


def test_no_relevant_chunk_gives_insufficient_without_llm(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, student: dict
) -> None:
    """Out-of-course sawal: rewrite ke baad bhi threshold neeche to jawab wali LLM call nahi (BR-04)."""
    fake_llm.replies = ["photosynthesis process in green plants"]
    response = ask(app_client, student["headers"], student["course_id"], "Explain photosynthesis in plants")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "insufficient_course_content"
    assert "couldn't find this in this course's materials" in body["answer"]
    assert body["sources"] == []
    assert len(rewrite_calls(fake_llm)) == 1 and answer_calls(fake_llm) == []
    saved = db.chat_messages.find_one({"_id": ObjectId(body["answer_message_id"])})
    assert saved["status"] == "insufficient_course_content"


def test_threshold_is_configurable(db: Database, fake_llm: FakeLLM, fake_store: FakeVectorStore) -> None:
    """RAG_MIN_SCORE se threshold badalta hai (TBD-03 calibration isi setting ko set karegi)."""
    client = _client(configured_settings(rag_min_score=0.99), db, fake_store, fake_llm)
    user = signup(client)
    course_id = add_course(db, user["id"])
    fake_store.add_chunks(course_namespace(course_id), [("Doc", "MVC pattern separates concerns")])
    body = ask(client, user["headers"], course_id, "MVC pattern explained simply").json()
    assert body["status"] == "insufficient_course_content" and answer_calls(fake_llm) == []


def test_empty_course_gives_insufficient(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, student: dict
) -> None:
    """FR-006 acceptance: index khali ho to bhi saaf limitation jawab, crash ya LLM nahi."""
    other_course = add_course(db, student["id"], name="Empty Course")
    body = ask(app_client, student["headers"], other_course, "What is MVC?").json()
    assert body["status"] == "insufficient_course_content" and answer_calls(fake_llm) == []


# ---------------------------------------------------------------- UT-03, UT-04, NFR-05


@pytest.mark.parametrize("question", ["", "   ", "\n\t"])
def test_ut03_empty_question_rejected_without_llm(
    app_client: TestClient, fake_llm: FakeLLM, fake_store: FakeVectorStore, student: dict, question: str
) -> None:
    """UT-03: khali sawal 400; na search na LLM."""
    response = ask(app_client, student["headers"], student["course_id"], question)
    assert response.status_code == 400
    assert response.json()["error"] == "empty_question"
    assert fake_llm.calls == [] and fake_store.queries == []


def test_too_long_question_is_rejected_without_echo(app_client: TestClient, fake_llm: FakeLLM, student: dict) -> None:
    """Bohat lamba sawal 400; response mein sawal wapas nahi aata."""
    question = "secretword " * 300
    response = ask(app_client, student["headers"], student["course_id"], question)
    assert response.status_code == 400 and response.json()["error"] == "question_too_long"
    assert "secretword" not in response.text and fake_llm.calls == []


def test_ut04_other_course_content_is_never_retrieved(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, fake_store: FakeVectorStore, student: dict
) -> None:
    """UT-04: Course B ka unique phrase Course A ke sawal mein nahi aata; search sirf A ke namespace mein."""
    course_b = add_course(db, student["id"], name="Course B")
    fake_store.add_chunks(course_namespace(course_b), [("B notes", "Zebra quantum protocol unique phrase")])

    body = ask(app_client, student["headers"], student["course_id"], "Zebra quantum protocol unique phrase").json()
    assert body["status"] == "insufficient_course_content"
    assert {ns for ns, _ in fake_store.queries} == {course_namespace(student["course_id"])}
    assert answer_calls(fake_llm) == []

    in_b = ask(app_client, student["headers"], course_b, "Zebra quantum protocol unique phrase").json()
    assert in_b["status"] == "answered" and in_b["sources"][0]["title"] == "B notes"
    assert "Zebra" in fake_llm.prompt_text() and "MVC" not in fake_llm.prompt_text()


def test_other_users_course_is_forbidden(
    app_client: TestClient, fake_llm: FakeLLM, fake_store: FakeVectorStore, student: dict
) -> None:
    """NFR-05 / Fig 4.3 step 5: doosre student ka course 403; search/LLM nahi."""
    bob = signup(app_client, email="bob@example.com")
    response = ask(app_client, bob["headers"], student["course_id"], "What is MVC?")
    assert response.status_code == 403 and response.json()["error"] == "course_access_denied"
    assert fake_store.queries == [] and fake_llm.calls == []


def test_requires_sign_in(app_client: TestClient, student: dict) -> None:
    """Session na ho to 401."""
    assert ask(app_client, {}, student["course_id"], "What is MVC?").status_code == 401


def test_unknown_course_id(app_client: TestClient, student: dict) -> None:
    """Ghalat course id 404."""
    assert ask(app_client, student["headers"], "not-an-id", "What is MVC?").status_code == 404


# ---------------------------------------------------------------- follow-ups (FR-007)


def test_follow_up_uses_session_history_and_previous_question(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, fake_store: FakeVectorStore, student: dict
) -> None:
    """FR-007: follow-up usi session mein; search mein pichla sawal, LLM ko pichli baat cheet milti hai."""
    fake_llm.replies = ["Layered architecture has layers [1].", "Drawbacks include overhead [1]."]
    first = ask(app_client, student["headers"], student["course_id"], "Explain layered architecture").json()
    second = ask(app_client, student["headers"], student["course_id"], "What are its drawbacks?", first["session_id"])
    body = second.json()
    assert second.status_code == 200 and body["session_id"] == first["session_id"]
    assert fake_store.queries[-1][1] == "Explain layered architecture\nWhat are its drawbacks?"
    turns = fake_llm.calls[-1]["turns"]
    assert [t.content for t in turns[:2]] == ["Explain layered architecture", "Layered architecture has layers [1]."]
    assert db.chat_sessions.find_one({"_id": ObjectId(body["session_id"])})["message_count"] == 4


def test_history_is_limited_to_recent_turns(db: Database, fake_llm: FakeLLM, fake_store: FakeVectorStore) -> None:
    """CHAT_HISTORY_TURNS se zyada purane messages prompt mein nahi jate."""
    client = _client(configured_settings(chat_history_turns=2), db, fake_store, fake_llm)
    user = signup(client)
    course_id = add_course(db, user["id"])
    fake_store.add_chunks(course_namespace(course_id), [("Doc", "mvc model view controller layers")])
    sid = ask(client, user["headers"], course_id, "mvc model one").json()["session_id"]
    ask(client, user["headers"], course_id, "mvc model two", sid)
    ask(client, user["headers"], course_id, "mvc model three", sid)
    turns = fake_llm.calls[-1]["turns"]
    assert len(turns) == 3 and turns[0].content == "mvc model two"


@pytest.mark.parametrize("bad_session", ["not-an-id", str(ObjectId())])
def test_unknown_session_is_404(app_client: TestClient, student: dict, bad_session: str) -> None:
    """Ghalat ya na-maujood session 404."""
    response = ask(app_client, student["headers"], student["course_id"], "What is MVC?", bad_session)
    assert response.status_code == 404 and response.json()["error"] == "chat_session_not_found"


def test_session_cannot_cross_users_or_courses(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, student: dict
) -> None:
    """NFR-05: doosre user ka ya doosre course ka session use nahi ho sakta (follow-up course-scoped rehta hai)."""
    sid = ask(app_client, student["headers"], student["course_id"], "What is MVC pattern?").json()["session_id"]
    other_course = add_course(db, student["id"], name="Another")
    assert ask(app_client, student["headers"], other_course, "And this?", sid).status_code == 404
    bob = signup(app_client, email="bob@example.com")
    bob_course = add_course(db, bob["id"], name="Bob course")
    assert ask(app_client, bob["headers"], bob_course, "And this?", sid).status_code == 404


# ---------------------------------------------------------------- failures (UC-04 exceptions, NFR-11)


def test_llm_failure_is_502_and_nothing_saved(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, student: dict
) -> None:
    """UC-04: AI timeout par error (retry ho sakta hai); turn save nahi hota, provider details nahi."""
    fake_llm.error = LLMError("timeout")
    response = ask(app_client, student["headers"], student["course_id"], "What does the MVC pattern separate?")
    assert response.status_code == 502
    assert response.json()["error"] == "ai_unavailable" and "timeout" not in response.json()["message"]
    assert db.chat_messages.count_documents({}) == 0 and db.chat_sessions.count_documents({}) == 0


def test_vector_store_failure_is_502(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, fake_store: FakeVectorStore, student: dict
) -> None:
    """Pinecone band ho to 502 retrieval_unavailable; LLM nahi."""
    fake_store.query_error = VectorStoreError("unavailable")
    response = ask(app_client, student["headers"], student["course_id"], "What does the MVC pattern separate?")
    assert response.status_code == 502 and response.json()["error"] == "retrieval_unavailable"
    assert fake_llm.calls == [] and db.chat_messages.count_documents({}) == 0


def _client(settings: Settings, db: Database, store: FakeVectorStore | None, llm: FakeLLM | None) -> TestClient:
    """Diye gaye settings aur (ho sakta hai None) store/LLM wali app."""
    app = create_app(settings, db=db)
    app.dependency_overrides[get_optional_vector_store] = lambda: store
    app.dependency_overrides[get_optional_llm] = lambda: llm
    return TestClient(app)


def test_missing_pinecone_is_503_after_access_checks(db: Database) -> None:
    """Pinecone keys na hon: pehle 403/400 checks, phir 503 (crash nahi)."""
    client = _client(configured_settings(), db, None, None)
    user = signup(client)
    course_id = add_course(db, user["id"])
    assert ask(client, user["headers"], course_id, " ").status_code == 400
    response = ask(client, user["headers"], course_id, "What is MVC?")
    assert response.status_code == 503 and response.json()["service"] == "pinecone"


def test_missing_groq_only_matters_when_answer_is_needed(db: Database) -> None:
    """Groq keys na hon: insufficient jawab phir bhi milta hai; asli jawab chahiye ho to 503 groq."""
    store = FakeVectorStore()
    client = _client(configured_settings(), db, store, None)
    user = signup(client)
    course_id = add_course(db, user["id"])
    store.add_chunks(course_namespace(course_id), [("Doc", "MVC pattern separates concerns")])
    assert ask(client, user["headers"], course_id, "photosynthesis basics").json()["status"] == (
        "insufficient_course_content"
    )
    response = ask(client, user["headers"], course_id, "MVC pattern separates concerns")
    assert response.status_code == 503 and response.json()["service"] == "groq"


def test_rate_limit_returns_429(db: Database) -> None:
    """API-06: minute mein had se zyada sawal 429 + retry_after_seconds."""
    store = FakeVectorStore()
    client = _client(configured_settings(chat_rate_per_minute=2), db, store, FakeLLM())
    user = signup(client)
    course_id = add_course(db, user["id"])
    store.add_chunks(course_namespace(course_id), [("Doc", "one two three")])
    assert ask(client, user["headers"], course_id, "one").status_code == 200
    assert ask(client, user["headers"], course_id, "two").status_code == 200
    third = ask(client, user["headers"], course_id, "three")
    assert third.status_code == 429
    assert third.json()["error"] == "too_many_requests" and 0 < third.json()["retry_after_seconds"] <= 61


def test_rate_limit_is_per_user(db: Database) -> None:
    """Ek user ki had doosre user ko nahi rokti."""
    store = FakeVectorStore()
    client = _client(configured_settings(chat_rate_per_minute=1), db, store, FakeLLM())
    alice, bob = signup(client), signup(client, email="bob@example.com")
    a_course, b_course = add_course(db, alice["id"]), add_course(db, bob["id"])
    for course_id in (a_course, b_course):
        store.add_chunks(course_namespace(course_id), [("Doc", "threads and processes")])
    assert ask(client, alice["headers"], a_course, "threads").status_code == 200
    assert ask(client, alice["headers"], a_course, "threads").status_code == 429
    assert ask(client, bob["headers"], b_course, "threads").status_code == 200


def test_answer_comes_back_as_plain_text(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, student: dict
) -> None:
    """User ki pasand: model Markdown likhe tab bhi jawab (aur saved message) saade text mein; citation rehta hai."""
    fake_llm.replies = ["## MVC\n**MVC** separates *three* parts [1].\n\n---\n- Model\n- View"]
    body = ask(app_client, student["headers"], student["course_id"], "What does the MVC pattern separate?").json()
    assert body["answer"] == "MVC\nMVC separates three parts [1].\n\n• Model\n• View"
    assert body["sources"][0]["cited"] is True
    saved = db.chat_messages.find_one({"_id": ObjectId(body["answer_message_id"])})
    assert saved["content"] == body["answer"]


def test_history_shows_old_markdown_answers_as_plain_text(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, student: dict
) -> None:
    """Is rule se pehle save hue jawab bhi history mein saade dikhte hain; user ka sawal nahi badalta."""
    fake_llm.replies = ["Plain [1]."]
    body = ask(app_client, student["headers"], student["course_id"], "What does the MVC pattern separate? **x**").json()
    db.chat_messages.update_one(
        {"_id": ObjectId(body["answer_message_id"])}, {"$set": {"content": "### Old\n**Bold** answer [1]."}}
    )
    messages = history(app_client, student["headers"], student["course_id"], session_id=body["session_id"]).json()[
        "messages"
    ]
    assert [m["content"] for m in messages] == ["What does the MVC pattern separate? **x**", "Old\nBold answer [1]."]


# ---------------------------------------------------------------- history (API-07, FR-007)


def history(client: TestClient, headers: dict, course_id: str, **params):
    """API-07 call."""
    return client.get(f"/api/courses/{course_id}/chat-history", params=params, headers=headers)


def test_history_is_chronological_and_paginated(app_client: TestClient, fake_llm: FakeLLM, student: dict) -> None:
    """API-07: purane se naye; page/limit/total/has_more."""
    for i in range(3):
        fake_llm.replies.append(f"Answer {i} [1]")
        ask(app_client, student["headers"], student["course_id"], f"MVC question {i}")
    page1 = history(app_client, student["headers"], student["course_id"], limit=4).json()
    assert [m["content"] for m in page1["messages"]] == [
        "MVC question 0",
        "Answer 0 [1]",
        "MVC question 1",
        "Answer 1 [1]",
    ]
    assert page1["total"] == 6 and page1["has_more"] is True
    page2 = history(app_client, student["headers"], student["course_id"], limit=4, page=2).json()
    assert [m["content"] for m in page2["messages"]] == ["MVC question 2", "Answer 2 [1]"] and page2[
        "has_more"
    ] is False
    assert page1["messages"][1]["sources"][0]["title"]


def test_history_search_is_literal_and_case_insensitive(
    app_client: TestClient, fake_llm: FakeLLM, student: dict
) -> None:
    """API-07 search: case-insensitive; regex characters literal maane jate hain."""
    ask(app_client, student["headers"], student["course_id"], "What is MVC (model view)?")
    ask(app_client, student["headers"], student["course_id"], "Layered architecture drawbacks")
    found = history(app_client, student["headers"], student["course_id"], search="mvc (MODEL").json()
    assert [m["content"] for m in found["messages"]] == ["What is MVC (model view)?"]
    assert history(app_client, student["headers"], student["course_id"], search=".*").json()["total"] == 0
    too_long = history(app_client, student["headers"], student["course_id"], search="x" * 101)
    assert too_long.status_code == 400


def test_history_filters_by_session(app_client: TestClient, student: dict) -> None:
    """session_id diya ho to sirf us thread ke messages."""
    first = ask(app_client, student["headers"], student["course_id"], "MVC one").json()["session_id"]
    ask(app_client, student["headers"], student["course_id"], "MVC two")
    body = history(app_client, student["headers"], student["course_id"], session_id=first).json()
    assert body["total"] == 2 and {m["session_id"] for m in body["messages"]} == {first}


def test_history_is_scoped_to_user_and_course(app_client: TestClient, db: Database, student: dict) -> None:
    """FR-007 acceptance: history sahi user ki; doosre course ki history alag; doosre user ko 403."""
    ask(app_client, student["headers"], student["course_id"], "MVC private question")
    other_course = add_course(db, student["id"], name="Other")
    assert history(app_client, student["headers"], other_course).json()["total"] == 0
    bob = signup(app_client, email="bob@example.com")
    assert history(app_client, bob["headers"], student["course_id"]).status_code == 403


def test_history_rejects_bad_pagination(app_client: TestClient, student: dict) -> None:
    """page/limit ki had se bahar 400."""
    assert history(app_client, student["headers"], student["course_id"], limit=0).status_code == 400
    assert history(app_client, student["headers"], student["course_id"], limit=101).status_code == 400
    assert history(app_client, student["headers"], student["course_id"], page=0).status_code == 400


def test_sessions_list_newest_first(app_client: TestClient, fake_llm: FakeLLM, student: dict) -> None:
    """FR-007: threads ki list, naya pehle, message count ke saath."""
    first = ask(app_client, student["headers"], student["course_id"], "MVC first thread").json()["session_id"]
    second = ask(app_client, student["headers"], student["course_id"], "MVC second thread").json()["session_id"]
    ask(app_client, student["headers"], student["course_id"], "MVC follow up", first)
    body = app_client.get(f"/api/courses/{student['course_id']}/chat-sessions", headers=student["headers"]).json()
    assert [s["id"] for s in body["sessions"]] == [first, second]
    assert body["sessions"][0]["message_count"] == 4 and body["sessions"][0]["title"] == "MVC first thread"


def test_deleted_data_is_not_returned(app_client: TestClient, db: Database, student: dict) -> None:
    """FR-007 acceptance / FR-004: data delete ke baad chat history wapas nahi aati."""
    ask(app_client, student["headers"], student["course_id"], "MVC before deletion")
    bob = signup(app_client, email="bob@example.com")
    bob_course = add_course(db, bob["id"], name="Bob course")
    ask(app_client, bob["headers"], bob_course, "Bob question")
    response = app_client.request(
        "DELETE",
        "/api/account/data",
        json={"action": "delete_data", "confirm": "delete_data"},
        headers=student["headers"],
    )
    assert response.status_code == 200 and "chat_history" in response.json()["deleted"]
    assert db.chat_messages.count_documents({"user_id": ObjectId(student["id"])}) == 0
    assert db.chat_sessions.count_documents({"user_id": ObjectId(student["id"])}) == 0
    assert db.chat_messages.count_documents({"user_id": ObjectId(bob["id"])}) == 2


# ---------------------------------------------------------------- Algorithm 1 addition: search-only rewrite


@pytest.fixture
def mpi_course(app_client: TestClient, db: Database, fake_store: FakeVectorStore, student: dict) -> str:
    """Parallel computing course jis mein MPI ka material hai."""
    course_id = add_course(db, student["id"], name="Parallel and Distributed Computing")
    fake_store.add_chunks(
        course_namespace(course_id),
        [("Lecture 7 MPI", "MPI message passing interface sends messages between processes")],
    )
    return course_id


def test_roman_urdu_question_is_answered_after_rewrite(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, fake_store: FakeVectorStore, student: dict, mpi_course: str
) -> None:
    """Roman Urdu sawal: rewrite ki English query se dobara search; jawab original sawal par."""
    question = "mpi kya hai bhai?"
    rewritten = "What is MPI message passing interface"
    fake_llm.replies = [rewritten, "MPI ek message passing interface hai [1]."]
    response = ask(app_client, student["headers"], mpi_course, question)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "answered" and body["answer"] == "MPI ek message passing interface hai [1]."
    assert body["sources"][0]["title"] == "Lecture 7 MPI" and body["sources"][0]["cited"] is True

    rewrite, answer = fake_llm.calls
    assert "search query" in rewrite["system"] and "Parallel and Distributed Computing" not in rewrite["system"]
    assert "Student question (data):\n<<<\nmpi kya hai bhai?\n>>>" in rewrite["turns"][0].content
    assert rewrite["max_tokens"] == rag.REWRITE_MAX_TOKENS
    assert "Question: mpi kya hai bhai?" in fake_llm.prompt_text() and rewritten not in fake_llm.prompt_text()
    assert "Roman Urdu using English letters only" in answer["system"]
    assert len(fake_store.queries) == 2 and {ns for ns, _ in fake_store.queries} == {course_namespace(mpi_course)}

    # Rewrite sirf search ke liye: response aur history mein nahi
    assert rewritten not in response.text
    saved = [m["content"] for m in db.chat_messages.find({"session_id": ObjectId(body["session_id"])})]
    assert saved == [question, "MPI ek message passing interface hai [1]."]


def test_question_above_threshold_needs_no_rewrite(
    app_client: TestClient, fake_llm: FakeLLM, fake_store: FakeVectorStore, student: dict, mpi_course: str
) -> None:
    """Step 1: original sawal threshold paar kare to seedha jawab, koi extra LLM call nahi."""
    body = ask(app_client, student["headers"], mpi_course, "What is MPI?").json()
    assert body["status"] == "answered"
    assert rewrite_calls(fake_llm) == [] and len(fake_llm.calls) == 1 and len(fake_store.queries) == 1


@pytest.mark.parametrize("kind", ["timeout", "rate_limited", "unavailable", "invalid_output"])
def test_rewrite_failure_is_graceful_insufficient(
    app_client: TestClient,
    db: Database,
    fake_llm: FakeLLM,
    fake_store: FakeVectorStore,
    student: dict,
    mpi_course: str,
    kind: str,
) -> None:
    """Rewrite fail/timeout: 502 nahi, saaf insufficient jawab; dobara search ya jawab wali call nahi."""
    fake_llm.error = LLMError(kind)
    response = ask(app_client, student["headers"], mpi_course, "mpi kya hai bhai?")
    assert response.status_code == 200
    assert response.json()["status"] == "insufficient_course_content"
    assert len(fake_store.queries) == 1
    assert db.chat_messages.count_documents({"status": "insufficient_course_content"}) == 1


@pytest.mark.parametrize("reply", ["", "   \n  ", '""'])
def test_empty_rewrite_gives_insufficient_without_second_search(
    app_client: TestClient, fake_llm: FakeLLM, fake_store: FakeVectorStore, student: dict, mpi_course: str, reply: str
) -> None:
    """Rewrite khali aaye to dobara search nahi; insufficient."""
    fake_llm.replies = [reply]
    body = ask(app_client, student["headers"], mpi_course, "mpi kya hai bhai?").json()
    assert body["status"] == "insufficient_course_content"
    assert len(fake_store.queries) == 1 and answer_calls(fake_llm) == []


def test_rewrite_counts_in_chat_rate_limit(db: Database) -> None:
    """Rewrite call chat rate limit mein ginti hoti hai: limit 2 par ek rewrite wala sawal poori had le leta hai."""
    store, llm = FakeVectorStore(), FakeLLM()
    client = _client(configured_settings(chat_rate_per_minute=2), db, store, llm)
    user = signup(client)
    course_id = add_course(db, user["id"])
    store.add_chunks(course_namespace(course_id), [("Doc", "MPI message passing interface")])
    llm.replies = ["unrelated cooking words", "unrelated cooking words"]
    assert ask(client, user["headers"], course_id, "mpi kya hai bhai?").json()["status"] == (
        "insufficient_course_content"
    )
    assert ask(client, user["headers"], course_id, "MPI").status_code == 429
    assert len(rewrite_calls(llm)) == 1


def test_rewrite_over_limit_is_429_without_llm(db: Database) -> None:
    """Sawal had ke andar ho lekin rewrite had se bahar: 429, rewrite call nahi hoti."""
    store, llm = FakeVectorStore(), FakeLLM()
    client = _client(configured_settings(chat_rate_per_minute=1), db, store, llm)
    user = signup(client)
    course_id = add_course(db, user["id"])
    response = ask(client, user["headers"], course_id, "mpi kya hai bhai?")
    assert response.status_code == 429 and llm.calls == []
    assert db.chat_messages.count_documents({}) == 0


def test_rewrite_can_be_disabled(db: Database) -> None:
    """CHAT_QUERY_REWRITE=false: purana Algorithm 1, threshold se neeche koi LLM call nahi."""
    store, llm = FakeVectorStore(), FakeLLM()
    client = _client(configured_settings(chat_query_rewrite=False), db, store, llm)
    user = signup(client)
    course_id = add_course(db, user["id"])
    store.add_chunks(course_namespace(course_id), [("Doc", "MPI message passing interface")])
    assert ask(client, user["headers"], course_id, "mpi kya hai bhai?").json()["status"] == (
        "insufficient_course_content"
    )
    assert llm.calls == []


def test_follow_up_rewrite_gets_previous_question(
    app_client: TestClient, fake_llm: FakeLLM, student: dict, mpi_course: str
) -> None:
    """Follow-up ka rewrite pichla sawal bhi data ke taur par leta hai ("iske" samajhne ke liye)."""
    first = ask(app_client, student["headers"], mpi_course, "What is MPI?").json()
    fake_llm.replies = ["MPI disadvantages"]
    ask(app_client, student["headers"], mpi_course, "iske nuqsanaat?", session_id=first["session_id"])
    content = rewrite_calls(fake_llm)[0]["turns"][0].content
    assert "Previous question (data):\n<<<\nWhat is MPI?\n>>>" in content
    assert "Student question (data):\n<<<\niske nuqsanaat?\n>>>" in content


def test_turns_saved_within_one_millisecond_keep_their_order(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, student: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    """FR-007: ghari na badle (ek hi ms) tab bhi history purane se naye; pehle ye test kabhi kabhi fail hota tha."""
    from app.services import chat_service

    frozen = utcnow()
    monkeypatch.setattr(chat_service, "utcnow", lambda: frozen)
    sid = ask(app_client, student["headers"], student["course_id"], "MVC question one").json()["session_id"]
    ask(app_client, student["headers"], student["course_id"], "MVC question two", sid)
    ask(app_client, student["headers"], student["course_id"], "MVC question three")
    messages = history(app_client, student["headers"], student["course_id"]).json()["messages"]
    assert [m["content"] for m in messages if m["session_id"] == sid][::2] == ["MVC question one", "MVC question two"]
    assert [m["content"] for m in messages][::2] == ["MVC question one", "MVC question two", "MVC question three"]
    times = [m["created_at"] for m in messages]
    assert times == sorted(times) and len(set(times)) == len(times)
