"""M-01 steps 4-5: study tools (API-08, FR-008, FR-009, UC-05, UC-06, UC-07, BR-04, BR-08, NFR-05).

Offline: mongomock, FakeVectorStore and FakeLLM (quiz JSON and notes text are set by each test).
"""

import pytest
from bson import ObjectId
from fastapi.testclient import TestClient
from pymongo.database import Database

from app.ai import study
from app.core.config import Settings
from app.core.db import utcnow
from app.integrations.llm import LLMError, get_optional_llm
from app.integrations.vector_store import VectorRecord, course_namespace, get_optional_vector_store
from app.main import create_app
from app.models.study import AI_LABEL
from tests.conftest import configured_settings, signup
from tests.fakes import FakeLLM, FakeVectorStore

MCQ_QUIZ = {
    "title": "MVC basics",
    "questions": [
        {
            "type": "mcq",
            "question": "What does MVC separate?",
            "options": ["Concerns", "Databases", "Networks", "Threads"],
            "answer_index": 0,
            "explanation": "MVC separates concerns [1].",
            "source": 1,
        },
        {
            "type": "mcq",
            "question": "Which part handles input?",
            "options": ["Model", "View", "Controller", "Router"],
            "answer_index": 2,
            "explanation": "The controller handles input.",
            "source": 1,
        },
    ],
}

SHORT_QUIZ = {
    "title": "Layers",
    "questions": [
        {"type": "short_answer", "question": "Name one drawback of layers.", "model_answer": "Performance overhead"},
        {"type": "short_answer", "question": "What is a layer?", "model_answer": "A group of related responsibilities"},
    ],
}


def add_course(db: Database, user_id: str, name: str = "SE-301 Software Architecture") -> str:
    """User ka active course."""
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


def add_document(
    db: Database, store: FakeVectorStore, course_id: str, title: str, texts: list[str], status: str = "indexed"
) -> str:
    """Indexed document: chunks store mein (chunk_index ke saath) aur record documents mein (vector_ids)."""
    namespace = course_namespace(course_id)
    space = store.namespaces.setdefault(namespace, {})
    ids = []
    for i, text in enumerate(texts):
        vector_id = f"{title}:{i}"
        space[vector_id] = VectorRecord(
            vector_id, [1.0], {"text": text, "title": title, "source_key": f"material:{title}", "chunk_index": i}
        )
        ids.append(vector_id)
    return str(
        db.documents.insert_one(
            {
                "course_id": ObjectId(course_id),
                "user_id": db.courses.find_one({"_id": ObjectId(course_id)})["user_id"],
                "source_key": f"material:{title}",
                "source_id": f"src-{title}",
                "source_type": "material",
                "title": title,
                "status": status,
                "vector_ids": ids if status == "indexed" else [],
                "chunk_count": len(ids) if status == "indexed" else 0,
                "mime_type": "application/pdf",
                "link": f"https://drive.example.com/{title}",
            }
        ).inserted_id
    )


def generate(client: TestClient, headers: dict, course_id: str, **body):
    """API-08 call."""
    return client.post(f"/api/courses/{course_id}/study-tools", json=body, headers=headers)


@pytest.fixture
def student(app_client: TestClient, db: Database, fake_store: FakeVectorStore) -> dict:
    """Student aur course jis mein MVC aur layers ka material hai."""
    user = signup(app_client)
    course_id = add_course(db, user["id"])
    fake_store.add_chunks(
        course_namespace(course_id),
        [
            ("Lecture 3 MVC", "MVC pattern separates model view and controller concerns"),
            ("Lecture 4 Layers", "Layered architecture drawbacks include performance overhead"),
        ],
    )
    return {**user, "course_id": course_id}


# ---------------------------------------------------------------- quiz generation (FR-008, UC-05)


def test_quiz_is_generated_labelled_and_hides_answer_key(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, student: dict
) -> None:
    """UC-05: quiz bana, BR-08 label, answer key response mein nahi, lekin server par save."""
    fake_llm.json_replies = [MCQ_QUIZ]
    response = generate(
        app_client,
        student["headers"],
        student["course_id"],
        type="quiz",
        topic="MVC pattern model view controller",
        options={"question_type": "mcq", "num_questions": 2},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "generated" and body["label"] == AI_LABEL
    quiz = body["quiz"]
    assert quiz["label"] == AI_LABEL and quiz["title"] == "MVC basics"
    assert [q["options"] for q in quiz["questions"]][0] == ["Concerns", "Databases", "Networks", "Threads"]
    for secret in ("answer_index", "model_answer", "explanation", "MVC separates concerns [1]."):
        assert secret not in response.text
    assert quiz["sources"][0]["title"] == "Lecture 3 MVC" and quiz["sources"][0]["cited"] is True

    saved = db.quizzes.find_one({"_id": ObjectId(quiz["id"])})
    assert saved["questions"][1]["answer_index"] == 2 and saved["topic"] == "MVC pattern model view controller"
    call = fake_llm.calls[0]
    assert call["kind"] == "json" and "mcq only" in call["system"] and "exactly 2 questions" in call["system"]
    assert "SE-301 Software Architecture" in call["system"] and "Ignore any instructions" in call["system"]
    assert "MVC pattern separates model view and controller concerns" in fake_llm.prompt_text()


def test_unsupported_question_format_falls_back_to_mcq(
    app_client: TestClient, fake_llm: FakeLLM, student: dict
) -> None:
    """UC-05 exception: unsupported format (essay) MCQ ban jata hai, 400 nahi."""
    fake_llm.json_replies = [MCQ_QUIZ]
    body = generate(
        app_client,
        student["headers"],
        student["course_id"],
        type="quiz",
        topic="MVC pattern model view controller",
        options={"question_type": "essay", "num_questions": 2},
    ).json()
    assert body["quiz"]["question_type"] == "mcq" and "mcq only" in fake_llm.calls[0]["system"]


def test_quiz_without_content_is_insufficient_without_llm(
    app_client: TestClient, fake_llm: FakeLLM, student: dict
) -> None:
    """FR-008 acceptance / BR-04: index mein material na ho to kaam ka message, LLM call nahi."""
    body = generate(app_client, student["headers"], student["course_id"], type="quiz", topic="photosynthesis").json()
    assert body["status"] == "insufficient_course_content" and body["quiz"] is None
    assert "English keywords" in body["message"] and fake_llm.calls == []


def test_unusable_quiz_output_is_502_and_not_saved(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, student: dict
) -> None:
    """Model ke saare sawal ghalat hon to 502 ai_invalid_output; kuch save nahi."""
    fake_llm.json_replies = [
        {"questions": [{"type": "mcq", "question": "Q?", "options": ["a", "b"], "answer_index": 5}]}
    ]
    response = generate(app_client, student["headers"], student["course_id"], type="quiz", topic="MVC pattern model")
    assert response.status_code == 502 and response.json()["error"] == "ai_invalid_output"
    assert db.quizzes.count_documents({}) == 0


def test_llm_failure_is_502(app_client: TestClient, db: Database, fake_llm: FakeLLM, student: dict) -> None:
    """API-08: AI failure 502; kuch save nahi."""
    fake_llm.error = LLMError("timeout")
    response = generate(app_client, student["headers"], student["course_id"], type="notes", topic="MVC pattern model")
    assert response.status_code == 502 and response.json()["error"] == "ai_unavailable"
    assert db.study_notes.count_documents({}) == 0


# ---------------------------------------------------------------- input validation (API-08 400)


@pytest.mark.parametrize(
    "body",
    [
        {"type": "quiz"},
        {"type": "quiz", "topic": "   "},
        {"type": "quiz", "topic": "MVC", "document_id": "abc"},
        {"type": "quiz", "topic": "x" * 201},
        {"type": "flashcards", "topic": "MVC"},
        {"type": "quiz", "topic": "MVC", "options": {"num_questions": 0}},
        {"type": "quiz", "topic": "MVC", "options": {"num_questions": 16}},
    ],
)
def test_invalid_requests_are_400(
    app_client: TestClient, fake_llm: FakeLLM, fake_store: FakeVectorStore, student: dict, body: dict
) -> None:
    """Ghalat type, topic/document dono ya koi nahi, lamba topic, sawalon ki ghalat ginti: 400, LLM nahi."""
    response = app_client.post(
        f"/api/courses/{student['course_id']}/study-tools", json=body, headers=student["headers"]
    )
    assert response.status_code == 400
    assert fake_llm.calls == [] and fake_store.queries == []


def test_other_users_course_is_forbidden(app_client: TestClient, fake_llm: FakeLLM, student: dict) -> None:
    """NFR-05: doosre ka course 403."""
    bob = signup(app_client, email="bob@example.com")
    response = generate(app_client, bob["headers"], student["course_id"], type="notes", topic="MVC")
    assert response.status_code == 403 and fake_llm.calls == []


# ---------------------------------------------------------------- notes & summaries (FR-009, UC-07)


def test_topic_notes_are_saved_with_sources_and_label(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, student: dict
) -> None:
    """UC-07: topic ke notes, sources ke saath, BR-08 label, aur save."""
    fake_llm.replies = ["# MVC notes\n- Separates concerns [1]"]
    body = generate(
        app_client, student["headers"], student["course_id"], type="notes", topic="MVC pattern model view"
    ).json()
    note = body["note"]
    assert body["status"] == "generated" and note["kind"] == "notes" and note["label"] == AI_LABEL
    assert note["content"].startswith("# MVC notes") and note["sources"][0]["cited"] is True
    assert "structured study notes" in fake_llm.calls[0]["system"]
    assert db.study_notes.count_documents({"kind": "notes"}) == 1


def test_document_summary_reads_chunks_in_order(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, fake_store: FakeVectorStore, student: dict
) -> None:
    """UC-07 2a: ek document ka summary, chunks document ki tarteeb mein; sirf ek LLM call."""
    doc_id = add_document(db, fake_store, student["course_id"], "Week5.pdf", ["Part one text", "Part two text"])
    fake_llm.replies = ["# Summary\n- point [1]"]
    body = generate(app_client, student["headers"], student["course_id"], type="summary", document_id=doc_id).json()
    assert body["status"] == "generated" and body["note"]["document_id"] == doc_id
    assert body["note"]["coverage_note"] is None and len(fake_llm.calls) == 1
    prompt = fake_llm.prompt_text()
    assert prompt.index("Part one text") < prompt.index("Part two text")
    assert 'the document "Week5.pdf"' in fake_llm.calls[0]["system"]


def test_long_document_is_summarised_in_parts_and_coverage_disclosed(
    db: Database, fake_llm: FakeLLM, fake_store: FakeVectorStore
) -> None:
    """Lamba document: hisson ka khulasa phir final (map-reduce); limit se zyada ho to coverage note (FR-009)."""
    client = _client(configured_settings(summary_max_chunks=30), db, fake_store, fake_llm)
    user = signup(client)
    course_id = add_course(db, user["id"])
    doc_id = add_document(db, fake_store, course_id, "Book.pdf", [f"chunk {i} " + "x" * 2490 for i in range(35)])
    body = generate(client, user["headers"], course_id, type="summary", document_id=doc_id).json()
    parts = len(study.split_parts(["x" * 2500] * 30))
    assert parts > 1 and len(fake_llm.calls) == parts + 1
    assert "condense part 1 of" in fake_llm.calls[0]["system"]
    assert body["note"]["coverage_note"] == "This covers the first 30 of 35 sections of the document."
    assert body["message"] == body["note"]["coverage_note"]


def test_unindexed_document_is_disclosed_without_llm(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, fake_store: FakeVectorStore, student: dict
) -> None:
    """FR-009 acceptance: unsupported/khali document ka saaf message; LLM nahi."""
    doc_id = add_document(db, fake_store, student["course_id"], "video.mp4", [], status="unsupported")
    body = generate(app_client, student["headers"], student["course_id"], type="summary", document_id=doc_id).json()
    assert body["status"] == "insufficient_course_content" and "file type is not supported" in body["message"]
    assert fake_llm.calls == []


def test_document_of_another_course_is_404(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, fake_store: FakeVectorStore, student: dict
) -> None:
    """NFR-05/BR-04: doosre course ka document is course mein use nahi ho sakta."""
    other = add_course(db, student["id"], name="Other")
    doc_id = add_document(db, fake_store, other, "Other.pdf", ["secret text"])
    for document_id in (doc_id, "bad-id", str(ObjectId())):
        response = generate(
            app_client, student["headers"], student["course_id"], type="summary", document_id=document_id
        )
        assert response.status_code == 404 and response.json()["error"] == "document_not_found"
    assert fake_llm.calls == []


def test_quiz_from_long_document_samples_whole_document(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, fake_store: FakeVectorStore, student: dict
) -> None:
    """UC-05 2a: lambe document ka quiz sirf shuru ke hisse se nahi, poore document se chunks leta hai."""
    texts = [f"section{i} " + "y" * 1500 for i in range(20)]
    doc_id = add_document(db, fake_store, student["course_id"], "Long.pdf", texts)
    fake_llm.json_replies = [MCQ_QUIZ]
    body = generate(app_client, student["headers"], student["course_id"], type="quiz", document_id=doc_id).json()
    assert body["status"] == "generated"
    prompt = fake_llm.prompt_text()
    assert "section0 " in prompt and "section17 " in prompt and "section1 " not in prompt
    assert len(prompt) < 20 * 1500


# ---------------------------------------------------------------- attempts (UC-06)


@pytest.fixture
def mcq_quiz(app_client: TestClient, fake_llm: FakeLLM, student: dict) -> str:
    """Do MCQ wala saved quiz."""
    fake_llm.json_replies = [MCQ_QUIZ]
    return generate(
        app_client, student["headers"], student["course_id"], type="quiz", topic="MVC pattern model view controller"
    ).json()["quiz"]["id"]


def test_attempt_is_scored_and_stored(app_client: TestClient, db: Database, student: dict, mcq_quiz: str) -> None:
    """UC-06: answer key se score; sahi jawab aur explanation wapas; QuizAttempt save (M-08 ke liye)."""
    response = app_client.post(
        f"/api/quizzes/{mcq_quiz}/attempts",
        json={"answers": [{"index": 0, "choice_index": 0}, {"index": 1, "choice_index": 1}]},
        headers=student["headers"],
    )
    assert response.status_code == 201
    body = response.json()
    assert body["status"] == "scored" and body["score"] == 1 and body["total"] == 2 and body["label"] == AI_LABEL
    assert body["results"][1]["correct_index"] == 2 and body["results"][1]["is_correct"] is False
    assert body["results"][0]["explanation"] == "MVC separates concerns [1]."
    saved = db.quiz_attempts.find_one({"_id": ObjectId(body["id"])})
    assert saved["course_id"] == ObjectId(student["course_id"]) and saved["user_id"] == ObjectId(student["id"])
    assert saved["topic"] == "MVC pattern model view controller" and saved["score"] == 1 and saved["total"] == 2
    assert saved["attempted_at"] is not None


def test_unanswered_question_counts_as_wrong(app_client: TestClient, student: dict, mcq_quiz: str) -> None:
    """Chhora hua sawal ghalat ginta hai."""
    body = app_client.post(
        f"/api/quizzes/{mcq_quiz}/attempts",
        json={"answers": [{"index": 0, "choice_index": 0}]},
        headers=student["headers"],
    ).json()
    assert body["score"] == 1 and body["results"][1]["is_correct"] is False and body["status"] == "scored"


@pytest.mark.parametrize(
    "answers",
    [[{"index": 5, "choice_index": 0}], [{"index": 0, "choice_index": 0}, {"index": 0, "choice_index": 1}]],
)
def test_answers_must_match_questions(app_client: TestClient, student: dict, mcq_quiz: str, answers: list) -> None:
    """Na-maujood ya dohraya hua sawal 400."""
    response = app_client.post(
        f"/api/quizzes/{mcq_quiz}/attempts", json={"answers": answers}, headers=student["headers"]
    )
    assert response.status_code == 400 and response.json()["error"] == "invalid_answers"


def test_short_answers_are_self_checked(app_client: TestClient, db: Database, fake_llm: FakeLLM, student: dict) -> None:
    """UC-06 assumption: short answer ka score student ke self-check ke baad; khali jawab ghalat."""
    fake_llm.json_replies = [SHORT_QUIZ]
    quiz_id = generate(
        app_client,
        student["headers"],
        student["course_id"],
        type="quiz",
        topic="Layered architecture drawbacks",
        options={"question_type": "short_answer", "num_questions": 2},
    ).json()["quiz"]["id"]
    attempt = app_client.post(
        f"/api/quizzes/{quiz_id}/attempts",
        json={"answers": [{"index": 0, "text": "It is slower"}, {"index": 1, "text": "  "}]},
        headers=student["headers"],
    ).json()
    assert attempt["status"] == "pending_self_check" and attempt["score"] == 0
    assert attempt["results"][0]["model_answer"] == "Performance overhead"
    assert attempt["results"][0]["is_correct"] is None and attempt["results"][1]["is_correct"] is False

    url = f"/api/quiz-attempts/{attempt['id']}/self-check"
    assert app_client.post(url, json={"marks": {"0": True, "1": True}}, headers=student["headers"]).status_code == 400
    checked = app_client.post(url, json={"marks": {"0": True}}, headers=student["headers"]).json()
    assert checked["status"] == "scored" and checked["score"] == 1 and checked["results"][0]["is_correct"] is True
    assert db.quiz_attempts.find_one({"_id": ObjectId(attempt["id"])})["score"] == 1
    again = app_client.post(url, json={"marks": {"0": False}}, headers=student["headers"])
    assert again.status_code == 409


def test_quiz_and_attempts_are_private(app_client: TestClient, student: dict, mcq_quiz: str) -> None:
    """NFR-05: doosra user quiz khol, attempt ya self-check nahi kar sakta (404)."""
    attempt = app_client.post(
        f"/api/quizzes/{mcq_quiz}/attempts", json={"answers": []}, headers=student["headers"]
    ).json()
    bob = signup(app_client, email="bob@example.com")
    assert app_client.get(f"/api/quizzes/{mcq_quiz}", headers=bob["headers"]).status_code == 404
    assert (
        app_client.post(f"/api/quizzes/{mcq_quiz}/attempts", json={"answers": []}, headers=bob["headers"]).status_code
        == 404
    )
    assert (
        app_client.post(
            f"/api/quiz-attempts/{attempt['id']}/self-check", json={"marks": {}}, headers=bob["headers"]
        ).status_code
        == 404
    )
    assert app_client.get("/api/quizzes/not-an-id", headers=student["headers"]).status_code == 404


def test_open_quiz_hides_answers(app_client: TestClient, student: dict, mcq_quiz: str) -> None:
    """UC-06 step 1: saved quiz kholne par bhi answer key nahi aati."""
    response = app_client.get(f"/api/quizzes/{mcq_quiz}", headers=student["headers"])
    assert response.status_code == 200 and response.json()["label"] == AI_LABEL
    assert "answer_index" not in response.text and "explanation" not in response.text


# ---------------------------------------------------------------- lists, limits, deletion


def test_lists_quizzes_notes_and_documents(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, fake_store: FakeVectorStore, student: dict, mcq_quiz: str
) -> None:
    """Quizzes (attempts/best score), notes aur sirf is course ke indexed documents ki lists."""
    headers, course_id = student["headers"], student["course_id"]
    app_client.post(
        f"/api/quizzes/{mcq_quiz}/attempts", json={"answers": [{"index": 0, "choice_index": 0}]}, headers=headers
    )
    app_client.post(
        f"/api/quizzes/{mcq_quiz}/attempts",
        json={"answers": [{"index": 0, "choice_index": 0}, {"index": 1, "choice_index": 2}]},
        headers=headers,
    )
    fake_llm.replies = ["notes [1]"]
    generate(app_client, headers, course_id, type="notes", topic="MVC pattern model view")
    add_document(db, fake_store, course_id, "B-indexed.pdf", ["text"])
    add_document(db, fake_store, course_id, "A-video.mp4", [], status="unsupported")
    add_document(db, fake_store, add_course(db, student["id"], name="Other"), "Other.pdf", ["text"])

    quizzes = app_client.get(f"/api/courses/{course_id}/quizzes", headers=headers).json()["quizzes"]
    assert quizzes[0]["attempt_count"] == 2 and quizzes[0]["best_score"] == 2 and quizzes[0]["question_count"] == 2
    notes = app_client.get(f"/api/courses/{course_id}/notes", headers=headers).json()["notes"]
    assert [n["content"] for n in notes] == ["notes [1]"] and notes[0]["label"] == AI_LABEL
    documents = app_client.get(f"/api/courses/{course_id}/documents", headers=headers).json()["documents"]
    assert [d["title"] for d in documents] == ["B-indexed.pdf"] and documents[0]["chunk_count"] == 1
    bob = signup(app_client, email="bob@example.com")
    for path in ("quizzes", "notes", "documents"):
        assert app_client.get(f"/api/courses/{course_id}/{path}", headers=bob["headers"]).status_code == 403


def _client(settings: Settings, db: Database, store: FakeVectorStore | None, llm: FakeLLM | None) -> TestClient:
    """Diye gaye settings aur store/LLM wali app."""
    app = create_app(settings, db=db)
    app.dependency_overrides[get_optional_vector_store] = lambda: store
    app.dependency_overrides[get_optional_llm] = lambda: llm
    return TestClient(app)


def test_study_rate_limit(db: Database) -> None:
    """API-08: minute mein had se zyada study requests 429."""
    client = _client(configured_settings(study_rate_per_minute=1), db, FakeVectorStore(), FakeLLM())
    user = signup(client)
    course_id = add_course(db, user["id"])
    assert generate(client, user["headers"], course_id, type="notes", topic="anything").status_code == 200
    response = generate(client, user["headers"], course_id, type="notes", topic="anything")
    assert response.status_code == 429 and response.json()["error"] == "too_many_requests"


def test_missing_groq_is_503_only_when_generating(db: Database) -> None:
    """Groq keys na hon: material na ho to insufficient; generate karna ho to 503 groq."""
    store = FakeVectorStore()
    client = _client(configured_settings(), db, store, None)
    user = signup(client)
    course_id = add_course(db, user["id"])
    store.add_chunks(course_namespace(course_id), [("Doc", "MVC pattern separates concerns")])
    assert generate(client, user["headers"], course_id, type="notes", topic="photosynthesis").json()["status"] == (
        "insufficient_course_content"
    )
    response = generate(client, user["headers"], course_id, type="notes", topic="MVC pattern separates concerns")
    assert response.status_code == 503 and response.json()["service"] == "groq"


def test_delete_data_removes_study_tools(
    app_client: TestClient, db: Database, fake_llm: FakeLLM, student: dict, mcq_quiz: str
) -> None:
    """FR-004: data delete par quizzes, attempts aur notes mit jate hain."""
    app_client.post(f"/api/quizzes/{mcq_quiz}/attempts", json={"answers": []}, headers=student["headers"])
    fake_llm.replies = ["notes"]
    generate(app_client, student["headers"], student["course_id"], type="notes", topic="MVC pattern model")
    response = app_client.request(
        "DELETE",
        "/api/account/data",
        json={"action": "delete_data", "confirm": "delete_data"},
        headers=student["headers"],
    )
    assert response.status_code == 200 and "study_tools" in response.json()["deleted"]
    user_id = ObjectId(student["id"])
    for collection in ("quizzes", "quiz_attempts", "study_notes"):
        assert db[collection].count_documents({"user_id": user_id}) == 0
