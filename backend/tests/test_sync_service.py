"""M-03 step 4: incremental sync (FR-010, FR-011, FR-012, UC-08, Algorithm 2, BR-04, BR-05, UT-04, UT-05, UT-06).

Everything is offline: mongomock, FakeGoogleClient (Classroom + Drive) and FakeVectorStore (Pinecone).
"""

from datetime import timedelta

import pytest
from bson import ObjectId
from pymongo.database import Database

from app.ai.extraction import DOCX, PPTX
from app.core.config import Settings
from app.core.db import utcnow
from app.integrations.google_client import GoogleError, GoogleProfile, GoogleTokens
from app.integrations.vector_store import VectorStoreError, course_namespace
from app.services import sync_service
from app.services.account_deletion import DeletionContext
from app.services.auth_service import new_user_document
from app.services.google_service import save_connection
from app.services.sync_service import run_sync_cycle, sync_user_courses
from tests.fakes import FakeGoogleClient, FakeVectorStore, make_docx, make_pdf, make_pptx

GCR = "gcr-se301"


def add_user(db: Database, settings: Settings, email: str = "student1@example.com", connect: bool = True) -> ObjectId:
    """Test user banata hai aur (chahein to) us ka Google connection save karta hai."""
    user_id = db.users.insert_one(new_user_document("Ali", email, "password")).inserted_id
    if connect:
        tokens = GoogleTokens("access-1", "refresh-1", utcnow() + timedelta(hours=1), [])
        save_connection(db, settings, user_id, tokens, GoogleProfile("sub-" + email, email, True, "Ali"))
    return user_id


def add_course(db: Database, user_id: ObjectId, gcr_id: str = GCR, name: str = "SE-301") -> dict:
    """User ka active course record (jaise M-02 import banata hai)."""
    doc = {
        "user_id": user_id,
        "gcr_course_id": gcr_id,
        "name": name,
        "status": "active",
        "sync_status": "pending",
        "last_synced_at": None,
    }
    doc["_id"] = db.courses.insert_one(doc).inserted_id
    return doc


def material(item_id: str, title: str, description: str = "", updated: str = "t1", attachments=None) -> dict:
    """Classroom courseWorkMaterial jaisa dict."""
    return {
        "id": item_id,
        "title": title,
        "description": description,
        "updateTime": updated,
        "state": "PUBLISHED",
        "alternateLink": f"https://classroom/{item_id}",
        "materials": attachments or [],
    }


def sync(db: Database, settings: Settings, google: FakeGoogleClient, store: FakeVectorStore, user_id: ObjectId):
    """User ke saare courses sync karta hai aur results deta hai."""
    return sync_user_courses(db, settings, google, store, user_id)


def course_state(db: Database, course: dict) -> dict:
    """Course ka taaza record."""
    return db.courses.find_one({"_id": course["_id"]})


@pytest.fixture
def world(db: Database, settings: Settings, fake_google: FakeGoogleClient, fake_store: FakeVectorStore) -> dict:
    """Ek connected user aur us ka ek course jis mein material, PDF aur Google Doc hain."""
    user_id = add_user(db, settings)
    course = add_course(db, user_id)
    pdf = fake_google.add_drive_file("f-pdf", "Week1.pdf", "application/pdf", make_pdf("Layered architecture basics"))
    gdoc = fake_google.add_drive_file(
        "f-doc", "Notes", "application/vnd.google-apps.document", b"Client server pattern notes"
    )
    fake_google.materials[GCR] = [material("m1", "Week 1", "Read chapter one", attachments=[pdf, gdoc])]
    fake_google.announcements[GCR] = [
        {"id": "a1", "text": "Quiz on Monday about MVC", "updateTime": "t1", "state": "PUBLISHED"}
    ]
    fake_google.coursework[GCR] = [
        {
            "id": "w1",
            "title": "Assignment 1",
            "description": "Design a layered system",
            "updateTime": "t1",
            "dueDate": {"year": 2026, "month": 12, "day": 20},
        }
    ]
    return {"user_id": user_id, "course": course, "namespace": course_namespace(str(course["_id"]))}


# ---------------------------------------------------------------- first sync (FR-010)


def test_first_sync_indexes_everything_with_metadata(db, settings, fake_google, fake_store, world) -> None:
    """FR-010: text, PDF aur Google Doc index; har chunk par course/source metadata; status success."""
    [result] = sync(db, settings, fake_google, fake_store, world["user_id"])
    assert result.status == "success"
    assert result.indexed == 5  # material text, PDF, Doc, announcement, assignment

    texts = " ".join(fake_store.texts(world["namespace"]))
    for phrase in [
        "Read chapter one",
        "Layered architecture basics",
        "Client server pattern notes",
        "Quiz on Monday",
        "Due date: 2026-12-20",
    ]:
        assert phrase in texts
    for record in fake_store.namespaces[world["namespace"]].values():
        meta = record.metadata
        assert meta["course_id"] == str(world["course"]["_id"])
        assert meta["source_id"] and meta["version"] and meta["source_type"]

    course = course_state(db, world["course"])
    assert course["sync_status"] == "success"
    assert course["last_synced_at"] is not None
    assert course["sync_lease_until"] is None
    assert db.documents.count_documents({"course_id": world["course"]["_id"], "status": "indexed"}) == 5


def test_sync_run_is_logged(db, settings, fake_google, fake_store, world) -> None:
    """NFR-03: har cycle ka nateeja sync_runs mein (status + ginti)."""
    sync(db, settings, fake_google, fake_store, world["user_id"])
    run = db.sync_runs.find_one({"course_id": world["course"]["_id"]})
    assert run["status"] == "success"
    assert run["counts"]["indexed"] == 5


# ---------------------------------------------------------------- incremental (FR-011, UT-05)


def test_unchanged_content_is_not_reembedded(db, settings, fake_google, fake_store, world) -> None:
    """UT-05: hash wahi ho to dobara embedding/download nahi; phir bhi success aur naya timestamp (UC-08 4a)."""
    sync(db, settings, fake_google, fake_store, world["user_id"])
    first_time = course_state(db, world["course"])["last_synced_at"]
    embedded, downloads = len(fake_store.embedded_texts), len(fake_google.downloads)

    [result] = sync(db, settings, fake_google, fake_store, world["user_id"])
    assert result.status == "success"
    assert result.unchanged == 5 and result.indexed == 0
    assert len(fake_store.embedded_texts) == embedded
    assert len(fake_google.downloads) == downloads
    assert course_state(db, world["course"])["last_synced_at"] >= first_time


def test_changed_item_is_reindexed_and_old_vectors_removed(db, settings, fake_google, fake_store, world) -> None:
    """FR-011: sirf badla hua item dobara index; purane version ke vectors mit jate hain."""
    sync(db, settings, fake_google, fake_store, world["user_id"])
    fake_google.materials[GCR][0]["description"] = "Read chapter two instead"
    fake_google.materials[GCR][0]["updateTime"] = "t2"

    [result] = sync(db, settings, fake_google, fake_store, world["user_id"])
    assert result.indexed == 1 and result.unchanged == 4
    texts = " ".join(fake_store.texts(world["namespace"]))
    assert "chapter two" in texts
    assert "chapter one" not in texts


def test_edited_drive_file_is_reindexed(db, settings, fake_google, fake_store, world) -> None:
    """Drive mein file badli (modifiedTime naya) to wo file dobara download aur index hoti hai."""
    sync(db, settings, fake_google, fake_store, world["user_id"])
    fake_google.drive_files["f-pdf"]["meta"]["modifiedTime"] = "2026-12-05T09:00:00Z"
    fake_google.drive_files["f-pdf"]["content"] = make_pdf("Microservices overview")
    fake_google.downloads.clear()

    [result] = sync(db, settings, fake_google, fake_store, world["user_id"])
    assert fake_google.downloads == ["f-pdf"]
    assert result.indexed == 1
    texts = " ".join(fake_store.texts(world["namespace"]))
    assert "Microservices overview" in texts and "Layered architecture" not in texts


def test_removed_item_vectors_and_records_are_deleted(db, settings, fake_google, fake_store, world) -> None:
    """Classroom se hata announcement: us ke vectors aur document record bhi mit jate hain."""
    sync(db, settings, fake_google, fake_store, world["user_id"])
    fake_google.announcements[GCR] = []

    [result] = sync(db, settings, fake_google, fake_store, world["user_id"])
    assert result.removed == 1
    assert "Quiz on Monday" not in " ".join(fake_store.texts(world["namespace"]))
    assert db.documents.count_documents({"source_type": "announcement"}) == 0


def test_draft_items_are_never_indexed(db, settings, fake_google, fake_store, world) -> None:
    """BR-02: sirf published content."""
    fake_google.materials[GCR].append({**material("m-draft", "Secret draft", "unreleased"), "state": "DRAFT"})
    sync(db, settings, fake_google, fake_store, world["user_id"])
    assert "unreleased" not in " ".join(fake_store.texts(world["namespace"]))


# ---------------------------------------------------------------- failures (BR-05, UT-06, NFR-03)


def test_gcr_timeout_keeps_last_successful_timestamp(db, settings, fake_google, fake_store, world) -> None:
    """UT-06: GCR timeout par failed status save, last_synced_at wahi, purane vectors salamat."""
    sync(db, settings, fake_google, fake_store, world["user_id"])
    before = course_state(db, world["course"])["last_synced_at"]
    vectors_before = len(fake_store.namespaces[world["namespace"]])

    fake_google.content_error = GoogleError("provider_error", 504)
    [result] = sync(db, settings, fake_google, fake_store, world["user_id"])

    course = course_state(db, world["course"])
    assert result.status == "failed"
    assert course["sync_status"] == "failed"
    assert course["last_sync_error"] == "google_unavailable"
    assert course["last_synced_at"] == before
    assert len(fake_store.namespaces[world["namespace"]]) == vectors_before  # kuch delete nahi hua
    assert db.sync_runs.find_one({"status": "failed"}) is not None


def test_first_sync_failure_never_reports_success(db, settings, fake_google, fake_store, world) -> None:
    """NFR-03: pehli sync fail ho to timestamp None hi rehta hai (jhoota success nahi)."""
    fake_google.content_error = GoogleError("rate_limited", 429)
    sync(db, settings, fake_google, fake_store, world["user_id"])
    course = course_state(db, world["course"])
    assert course["sync_status"] == "failed"
    assert course["last_sync_error"] == "google_quota_exceeded"
    assert course["last_synced_at"] is None


def test_partial_failure_is_retried_next_cycle_only_for_failed_source(
    db, settings, fake_google, fake_store, world
) -> None:
    """UC-08 exception: ek file fail -> course failed; agli cycle mein sirf wahi file dobara, phir success."""
    fake_google.download_errors["f-pdf"] = GoogleError("provider_error", 503)
    [first] = sync(db, settings, fake_google, fake_store, world["user_id"])
    assert first.status == "failed" and first.failed == 1 and first.indexed == 4
    assert course_state(db, world["course"])["last_synced_at"] is None
    failed_doc = db.documents.find_one({"status": "failed"})
    assert failed_doc["error_category"] == "google_unavailable" and failed_doc["attempts"] == 1

    del fake_google.download_errors["f-pdf"]
    fake_google.downloads.clear()
    [second] = sync(db, settings, fake_google, fake_store, world["user_id"])
    assert second.status == "success" and second.indexed == 1 and second.unchanged == 4
    assert fake_google.downloads == ["f-pdf"]
    assert course_state(db, world["course"])["last_synced_at"] is not None


def test_embedding_failure_is_a_vector_store_error(db, settings, fake_google, fake_store, world) -> None:
    """Embedding/Pinecone ka masla: vector_store_unavailable, timestamp qaim."""
    fake_store.embed_error = VectorStoreError("unavailable")
    [result] = sync(db, settings, fake_google, fake_store, world["user_id"])
    assert result.status == "failed"
    assert course_state(db, world["course"])["last_sync_error"] == "vector_store_unavailable"
    assert course_state(db, world["course"])["last_synced_at"] is None


def test_repeatedly_failing_source_waits_six_hours(db, settings, fake_google, fake_store, world) -> None:
    """TBD-01: 5 dafa fail ho chuka source 6 ghante tak dobara download nahi hota, course failed rehta hai."""
    fake_google.download_errors["f-pdf"] = GoogleError("provider_error", 503)
    sync(db, settings, fake_google, fake_store, world["user_id"])
    db.documents.update_one({"status": "failed"}, {"$set": {"attempts": 5, "last_error_at": utcnow()}})
    del fake_google.download_errors["f-pdf"]
    fake_google.downloads.clear()

    [result] = sync(db, settings, fake_google, fake_store, world["user_id"])
    assert fake_google.downloads == []
    assert result.status == "failed"

    db.documents.update_one({"status": "failed"}, {"$set": {"last_error_at": utcnow() - timedelta(hours=7)}})
    [later] = sync(db, settings, fake_google, fake_store, world["user_id"])
    assert later.status == "success"


def test_unexpected_crash_never_leaves_course_syncing(
    db, settings, fake_google, fake_store, world, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Code mein bug ho tab bhi course 'syncing' mein atka nahi rehta; internal_error, lease khul jati hai."""

    def boom(*args, **kwargs):
        raise RuntimeError("bug")

    monkeypatch.setattr(sync_service, "split_into_chunks", boom)
    [result] = sync(db, settings, fake_google, fake_store, world["user_id"])
    course = course_state(db, world["course"])
    assert result.error_category == "internal_error"
    assert course["sync_status"] == "failed" and course["sync_lease_until"] is None


# ---------------------------------------------------------------- what is not indexed (TBD-02)


def test_unsupported_and_unreadable_files_do_not_fail_the_course(db, settings, fake_google, fake_store, world) -> None:
    """Image, link, video, bari file, scanned PDF, kharab PDF, inaccessible file: skip hote hain, failure nahi."""
    fg = fake_google
    image = fg.add_drive_file("f-img", "diagram.png", "image/png", b"\x89PNG")
    big = fg.add_drive_file("f-big", "huge.pdf", "application/pdf", b"x" * (2 * 1024 * 1024))
    scanned = fg.add_drive_file("f-scan", "scan.pdf", "application/pdf", make_pdf(""))
    corrupt = fg.add_drive_file("f-bad", "bad.pdf", "application/pdf", b"%PDF-1.4 broken")
    gone = {"driveFile": {"driveFile": {"id": "f-gone", "title": "deleted file"}}}
    link = {"link": {"url": "https://example.com/article", "title": "Article"}}
    video = {"youtubeVideo": {"id": "yt1", "alternateLink": "https://youtube.com/watch?v=yt1", "title": "Lecture"}}
    fg.materials[GCR].append(material("m2", "Extras", attachments=[image, big, scanned, corrupt, gone, link, video]))
    small = Settings(**{**settings.model_dump(), "max_file_mb": 1})

    [result] = sync(db, small, fg, fake_store, world["user_id"])
    assert result.status == "success"
    assert result.skipped == 7
    reasons = {d["title"]: (d["status"], d["reason"]) for d in db.documents.find({"status": {"$ne": "indexed"}})}
    assert reasons["diagram.png"] == ("unsupported", "image/png")
    assert reasons["huge.pdf"] == ("unsupported", "too_large")
    assert reasons["scan.pdf"] == ("empty", "no_text")
    assert reasons["bad.pdf"][0] == "unreadable"
    assert reasons["deleted file"] == ("unsupported", "no_access")
    assert reasons["Article"] == ("unsupported", "link")


def test_temporary_drive_metadata_error_is_a_failure(db, settings, fake_google, fake_store, world) -> None:
    """Drive metadata par 503 temporary hai: failed (retry hoga), unsupported nahi."""
    fake_google.drive_meta_errors["f-doc"] = GoogleError("provider_error", 503)
    [result] = sync(db, settings, fake_google, fake_store, world["user_id"])
    assert result.status == "failed" and result.failed == 1


# ---------------------------------------------------------------- Word / PowerPoint (TBD-02 extension)


def add_office_files(fg: FakeGoogleClient) -> None:
    """Course mein ek .pptx, ek .docx, ek video aur ek inaccessible file wala material jorta hai."""
    pptx = fg.add_drive_file("f-pptx", "Lecture 5.pptx", PPTX, make_pptx([("MVC Pattern", "Model View Controller")]))
    docx = fg.add_drive_file("f-docx", "Lab 2.docx", DOCX, make_docx("Lab manual for observer pattern"))
    video = fg.add_drive_file("f-vid", "recording.mp4", "video/mp4", b"\x00\x00")
    gone = {"driveFile": {"driveFile": {"id": "f-gone", "title": "deleted file"}}}
    fg.materials[GCR].append(material("m2", "Week 5", attachments=[pptx, docx, video, gone]))


def test_word_and_powerpoint_files_are_indexed(db, settings, fake_google, fake_store, world) -> None:
    """FR-010: .pptx aur .docx ka text chunks ban kar course namespace mein jata hai."""
    add_office_files(fake_google)
    [result] = sync(db, settings, fake_google, fake_store, world["user_id"])
    assert result.status == "success"
    texts = " ".join(fake_store.texts(world["namespace"]))
    assert "Model View Controller" in texts and "Slide 1" in texts
    assert "Lab manual for observer pattern" in texts
    statuses = {d["title"]: d["status"] for d in db.documents.find({"course_id": world["course"]["_id"]})}
    assert statuses["Lecture 5.pptx"] == "indexed"
    assert statuses["Lab 2.docx"] == "indexed"
    assert statuses["recording.mp4"] == "unsupported"


def test_previously_unsupported_office_files_are_reindexed_once(
    db, settings, fake_google, fake_store, world, monkeypatch
) -> None:
    """Pehle unsupported .pptx/.docx ab index hoti hain; baaki unchanged sources dobara process nahi (UT-05)."""
    add_office_files(fake_google)
    real_method = sync_service.extraction_method
    monkeypatch.setattr(
        sync_service, "extraction_method", lambda mime: None if mime in (DOCX, PPTX) else real_method(mime)
    )
    sync(db, settings, fake_google, fake_store, world["user_id"])  # purana code: office files unsupported
    assert db.documents.count_documents({"reason": {"$in": [DOCX, PPTX]}, "status": "unsupported"}) == 2
    monkeypatch.setattr(sync_service, "extraction_method", real_method)

    downloads_before, embedded_before = len(fake_google.downloads), len(fake_store.embedded_texts)
    [result] = sync(db, settings, fake_google, fake_store, world["user_id"])

    assert result.status == "success"
    assert result.indexed == 2
    assert fake_google.downloads[downloads_before:] == ["f-pptx", "f-docx"]  # sirf office files dobara aayin
    new_texts = " ".join(fake_store.embedded_texts[embedded_before:])
    assert "Model View Controller" in new_texts and "observer pattern" in new_texts
    assert "Layered architecture basics" not in new_texts  # PDF ko haath nahi laga
    statuses = {
        d["title"]: (d["status"], d["reason"]) for d in db.documents.find({"course_id": world["course"]["_id"]})
    }
    assert statuses["Lecture 5.pptx"] == ("indexed", None)
    assert statuses["Lab 2.docx"] == ("indexed", None)
    assert statuses["recording.mp4"] == ("unsupported", "video/mp4")
    assert statuses["deleted file"] == ("unsupported", "no_access")

    downloads_after = len(fake_google.downloads)
    [again] = sync(db, settings, fake_google, fake_store, world["user_id"])
    assert again.indexed == 0 and len(fake_google.downloads) == downloads_after  # ab dobara nahi (UT-05)


def test_corrupt_powerpoint_is_unreadable_not_failed(db, settings, fake_google, fake_store, world) -> None:
    """Kharab .pptx 'unreadable' hoti hai; course phir bhi success (BR-05 timestamp update)."""
    bad = fake_google.add_drive_file("f-badppt", "broken.pptx", PPTX, b"PK\x03\x04 not really")
    fake_google.materials[GCR].append(material("m3", "Broken", attachments=[bad]))
    [result] = sync(db, settings, fake_google, fake_store, world["user_id"])
    assert result.status == "success"
    doc = db.documents.find_one({"title": "broken.pptx"})
    assert doc["status"] == "unreadable" and doc["reason"] == "unreadable_pptx"
    assert course_state(db, world["course"])["last_synced_at"] is not None


# ---------------------------------------------------------------- isolation (BR-04, UT-04)


def test_courses_are_isolated_in_their_own_namespaces(db, settings, fake_google, fake_store, world) -> None:
    """UT-04/BR-04: course B ka unique phrase course A ke namespace mein kabhi nahi aata."""
    other = add_course(db, world["user_id"], gcr_id="gcr-cs305", name="CS-305")
    fake_google.materials["gcr-cs305"] = [material("b1", "Graphs", "Dijkstra shortest path unique phrase")]

    sync(db, settings, fake_google, fake_store, world["user_id"])
    ns_a, ns_b = world["namespace"], course_namespace(str(other["_id"]))
    assert "Dijkstra" not in " ".join(fake_store.texts(ns_a))
    assert "Dijkstra" in " ".join(fake_store.texts(ns_b))
    assert all(r.metadata["course_id"] == str(other["_id"]) for r in fake_store.namespaces[ns_b].values())


def test_same_classroom_course_for_two_students_is_kept_separate(db, settings, fake_google, fake_store) -> None:
    """Decided: namespace har user ke course record ka; do students ke vectors alag rehte hain (BR-02)."""
    u1, u2 = add_user(db, settings, "s1@example.com"), add_user(db, settings, "s2@example.com")
    c1, c2 = add_course(db, u1), add_course(db, u2)
    fake_google.materials[GCR] = [material("m1", "Shared", "shared content")]
    sync(db, settings, fake_google, fake_store, u1)
    sync(db, settings, fake_google, fake_store, u2)
    assert course_namespace(str(c1["_id"])) != course_namespace(str(c2["_id"]))
    assert fake_store.texts(course_namespace(str(c1["_id"])))
    assert fake_store.texts(course_namespace(str(c2["_id"])))


# ---------------------------------------------------------------- connection state (UC-14, FR-002)


def test_reauth_required_marks_courses_failed_and_keeps_timestamp(db, settings, fake_google, fake_store, world) -> None:
    """Refresh token reject: saare courses google_reauth_required, kuch index nahi, timestamp qaim."""
    sync(db, settings, fake_google, fake_store, world["user_id"])
    before = course_state(db, world["course"])["last_synced_at"]
    db.google_connections.update_one({}, {"$set": {"expires_at": utcnow() - timedelta(hours=1)}})
    fake_google.refresh_error = GoogleError("invalid_grant", 400)

    [result] = sync(db, settings, fake_google, fake_store, world["user_id"])
    course = course_state(db, world["course"])
    assert result.error_category == "google_reauth_required"
    assert course["sync_status"] == "failed" and course["last_synced_at"] == before


def test_disconnected_user_is_not_synced(db, settings, fake_google, fake_store) -> None:
    """UC-14: Google disconnect ke baad sync ruk jati hai."""
    user_id = add_user(db, settings, connect=False)
    course = add_course(db, user_id)
    assert sync(db, settings, fake_google, fake_store, user_id) == []
    assert course_state(db, course)["sync_status"] == "pending"


def test_running_sync_holds_a_lease(db, settings, fake_google, fake_store, world) -> None:
    """Do syncs ek course par ek saath nahi: lease ho to 'busy', kuch nahi badalta."""
    db.courses.update_one(
        {"_id": world["course"]["_id"]}, {"$set": {"sync_lease_until": utcnow() + timedelta(minutes=5)}}
    )
    [result] = sync(db, settings, fake_google, fake_store, world["user_id"])
    assert result.status == "busy"
    assert fake_store.embedded_texts == []

    db.courses.update_one(
        {"_id": world["course"]["_id"]}, {"$set": {"sync_lease_until": utcnow() - timedelta(minutes=1)}}
    )
    [result] = sync(db, settings, fake_google, fake_store, world["user_id"])
    assert result.status == "success"  # purani (expired) lease rukawat nahi


# ---------------------------------------------------------------- polling cycle (FR-011)


def test_cycle_syncs_only_courses_that_are_due(db, settings, fake_google, fake_store, world) -> None:
    """Interval guzra ho to sync; abhi abhi try hua course is cycle mein skip."""
    recent = add_course(db, world["user_id"], gcr_id="gcr-recent", name="Recent")
    db.courses.update_one({"_id": recent["_id"]}, {"$set": {"last_sync_attempt_at": utcnow()}})

    summary = run_sync_cycle(db, settings, fake_google, fake_store)
    assert summary == {"users": 1, "courses": 1, "failed": 0}
    assert course_state(db, world["course"])["sync_status"] == "success"
    assert course_state(db, recent)["sync_status"] == "pending"

    assert run_sync_cycle(db, settings, fake_google, fake_store)["courses"] == 0  # dobara foran nahi


def test_cycle_continues_when_one_user_breaks(
    db, settings, fake_google, fake_store, world, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Ek user ka crash doosre users ki sync nahi rokta."""
    second = add_user(db, settings, "s2@example.com")
    add_course(db, second, gcr_id="gcr-2")
    real = sync_service.sync_user_courses

    def flaky(db_, settings_, google_, store_, user_id, course_ids=None):
        if user_id == world["user_id"]:
            raise RuntimeError("bug")
        return real(db_, settings_, google_, store_, user_id, course_ids)

    monkeypatch.setattr(sync_service, "sync_user_courses", flaky)
    summary = run_sync_cycle(db, settings, fake_google, fake_store)
    assert summary["users"] == 2 and summary["failed"] == 1 and summary["courses"] == 1


# ---------------------------------------------------------------- deletion (FR-004)


def test_knowledge_base_deletion_removes_namespaces_and_records(db, settings, fake_google, fake_store, world) -> None:
    """Delete data: user ke course namespaces, documents aur sync logs sab mit jate hain."""
    sync(db, settings, fake_google, fake_store, world["user_id"])
    sync_service.delete_knowledge_base(DeletionContext(db, world["user_id"], fake_store))
    assert world["namespace"] not in fake_store.namespaces
    assert db.documents.count_documents({}) == 0
    assert db.sync_runs.count_documents({}) == 0


def test_knowledge_base_deletion_without_pinecone_goes_to_retry(db, settings, fake_google, fake_store, world) -> None:
    """Vectors hon aur Pinecone configured na ho to step fail (retry queue), records nahi mitte."""
    sync(db, settings, fake_google, fake_store, world["user_id"])
    with pytest.raises(RuntimeError):
        sync_service.delete_knowledge_base(DeletionContext(db, world["user_id"], None))
    assert db.documents.count_documents({}) > 0


def test_document_counts_for_status_api(db, settings, fake_google, fake_store, world) -> None:
    """API-09 ke liye ginti: indexed / failed / skipped."""
    fake_google.download_errors["f-pdf"] = GoogleError("provider_error", 503)
    fake_google.materials[GCR].append(
        material("m3", "Pic", attachments=[fake_google.add_drive_file("f-img", "p.png", "image/png", b"x")])
    )
    sync(db, settings, fake_google, fake_store, world["user_id"])
    counts = sync_service.course_document_counts(db, world["course"]["_id"])
    assert counts == {"indexed": 5, "failed": 1, "skipped": 1}
