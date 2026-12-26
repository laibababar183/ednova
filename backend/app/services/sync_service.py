"""Incremental knowledge-base sync (FR-010, FR-011, FR-012, UC-08, Algorithm 2, BR-02, BR-05, NFR-03).

Flow per course (matches SRS Figure 4.4 sequence diagram and Figure 4.6 states):
1. Take a lease (status -> syncing) so two syncs never run on one course at the same time.
2. List authorised Classroom items and their versions (sync_items).
3. Compare with stored `documents`; only new/changed (or previously failed) sources are processed.
4. For each: fetch content -> extract text -> chunk -> embed -> upsert to the course namespace -> save version.
5. Sources that disappeared from Classroom have their vectors and records removed.
6. No failures -> status success + last_synced_at = now. Any failure -> status failed, last_synced_at kept (BR-05).
"""

import hashlib
import logging
import uuid
from dataclasses import dataclass, field
from datetime import timedelta

from bson import ObjectId
from pymongo.database import Database

from app.ai.chunking import split_into_chunks
from app.ai.extraction import EXPORT_MIME, ExtractionError, extract_text, extraction_method
from app.core.config import Settings
from app.core.db import as_utc, utcnow
from app.core.errors import AppError
from app.integrations.google_client import GoogleClient, GoogleError
from app.integrations.vector_store import VectorRecord, VectorStore, VectorStoreError, course_namespace
from app.models.sync import (
    DOC_EMPTY,
    DOC_FAILED,
    DOC_INDEXED,
    DOC_UNREADABLE,
    DOC_UNSUPPORTED,
    SETTLED_DOC_STATES,
)
from app.services.account_deletion import DeletionContext, DeletionStep, register_data_step
from app.services.assignment_sync import refresh_assignments
from app.services.google_tokens import get_valid_access_token
from app.services.sync_items import PERMANENT_DRIVE_ERRORS, SourceItem, collect_source_items

logger = logging.getLogger("ednova")

LEASE_DURATION = timedelta(minutes=30)
# TBD-01 decision: a source failing 5+ times is retried at most once every 6 hours
SLOW_RETRY_AFTER_ATTEMPTS = 5
SLOW_RETRY_INTERVAL = timedelta(hours=6)


@dataclass
class CourseSyncResult:
    """Ek course ki sync ka nateeja (sync_runs log aur tests ke liye)."""

    course_id: str
    status: str
    indexed: int = 0
    unchanged: int = 0
    skipped: int = 0
    removed: int = 0
    failed: int = 0
    error_category: str | None = None


@dataclass
class _Run:
    """Ek course sync ke dauran ki halat."""

    db: Database
    settings: Settings
    google: GoogleClient
    store: VectorStore
    course: dict
    access_token: str
    run_id: str
    result: CourseSyncResult
    errors: list[str] = field(default_factory=list)

    @property
    def namespace(self) -> str:
        """Is course ka Pinecone namespace (BR-04)."""
        return course_namespace(str(self.course["_id"]))

    def fail(self, category: str) -> None:
        """Ek source fail hua; course ki sync 'failed' hogi (BR-05)."""
        self.result.failed += 1
        self.errors.append(category)


def google_error_category(kind: str) -> str:
    """GoogleError kind ko sync error category mein badalta hai (FR-012: failures distinguishable)."""
    return {
        "forbidden": "google_scope_missing",
        "rate_limited": "google_quota_exceeded",
        "unauthorized": "google_reauth_required",
        "invalid_grant": "google_reauth_required",
    }.get(kind, "google_unavailable")


def _doc_ref(course_id: ObjectId, source_key: str) -> str:
    """Document ka chhota stable ID jo vector IDs ka prefix banta hai."""
    return hashlib.sha256(f"{course_id}|{source_key}".encode()).hexdigest()[:24]


# ---------------------------------------------------------------- leases and course status


def _acquire_lease(db: Database, course_id: ObjectId) -> bool:
    """Course par lease leta hai (status -> syncing); doosri sync chal rahi ho to False."""
    now = utcnow()
    result = db.courses.update_one(
        {
            "_id": course_id,
            "status": "active",
            "$or": [{"sync_lease_until": None}, {"sync_lease_until": {"$lt": now}}],
        },
        {"$set": {"sync_status": "syncing", "sync_lease_until": now + LEASE_DURATION, "last_sync_attempt_at": now}},
    )
    return result.modified_count == 1


def _finish_course(db: Database, course_id: ObjectId, error_category: str | None) -> None:
    """BR-05: kamyabi par hi last_synced_at badalta hai; nakami par category save, purana timestamp qaim."""
    now = utcnow()
    if error_category is None:
        update = {"sync_status": "success", "last_synced_at": now, "last_sync_error": None}
    else:
        update = {"sync_status": "failed", "last_sync_error": error_category}
    db.courses.update_one({"_id": course_id}, {"$set": {**update, "sync_lease_until": None}})


def mark_courses_failed(db: Database, course_ids: list[ObjectId], category: str) -> None:
    """Account-level masla (jaise Google reauth): saare courses failed, purana timestamp qaim (BR-05)."""
    if not course_ids:
        return
    db.courses.update_many(
        {"_id": {"$in": course_ids}, "$or": [{"sync_lease_until": None}, {"sync_lease_until": {"$lt": utcnow()}}]},
        {"$set": {"sync_status": "failed", "last_sync_error": category, "last_sync_attempt_at": utcnow()}},
    )


# ---------------------------------------------------------------- per-source processing


def _settle(run: _Run, source: SourceItem, stored: dict | None, status: str, reason: str | None) -> None:
    """Jo source index nahi hoga (unsupported/empty/unreadable): purane vectors hata kar halat save karta hai."""
    old_ids = (stored or {}).get("vector_ids") or []
    if old_ids:
        run.store.delete(run.namespace, old_ids)
    _save_document(run, source, status=status, vector_ids=[], reason=reason)
    run.result.skipped += 1


def _save_document(run: _Run, source: SourceItem, *, status: str, vector_ids: list[str], reason: str | None) -> None:
    """documents record likhta hai (SRS 4.4 Document: course_id, source_id, title, version_hash, indexed_at)."""
    now = utcnow()
    run.db.documents.update_one(
        {"course_id": run.course["_id"], "source_key": source.source_key},
        {
            "$set": {
                "user_id": run.course["user_id"],
                "source_id": source.source_id,
                "source_type": source.source_type,
                "title": source.title,
                "link": source.link,
                "mime_type": source.mime_type,
                "version_hash": source.version_hash,
                "status": status,
                "reason": reason,
                "vector_ids": vector_ids,
                "chunk_count": len(vector_ids),
                "indexed_at": now,
                "error_category": None,
                "attempts": 0,
            },
            "$setOnInsert": {"created_at": now},
        },
        upsert=True,
    )


def _record_failure(run: _Run, source: SourceItem, category: str) -> None:
    """Source fail hua: purana version/vectors qaim rehte hain, agli cycle mein dobara koshish (UC-08)."""
    now = utcnow()
    run.db.documents.update_one(
        {"course_id": run.course["_id"], "source_key": source.source_key},
        {
            "$set": {
                "user_id": run.course["user_id"],
                "source_id": source.source_id,
                "source_type": source.source_type,
                "title": source.title,
                "status": DOC_FAILED,
                "error_category": category,
                "last_error_at": now,
            },
            "$inc": {"attempts": 1},
            "$setOnInsert": {"created_at": now, "version_hash": None, "vector_ids": []},
        },
        upsert=True,
    )
    run.fail(category)


def _load_text(run: _Run, source: SourceItem, stored: dict | None) -> str | None:
    """Source ka text laata hai; index na hone wali file ho to khud settle karke None deta hai."""
    if source.text is not None:
        return source.text
    method = extraction_method(source.mime_type)
    if method is None:
        _settle(run, source, stored, DOC_UNSUPPORTED, source.mime_type or "unknown_type")
        return None
    max_bytes = run.settings.max_file_mb * 1024 * 1024
    file_id = source.drive_file_id or ""
    try:
        if method == "export":
            data = run.google.export_drive_file(run.access_token, file_id, EXPORT_MIME, max_bytes)
        else:
            data = run.google.download_drive_file(run.access_token, file_id, max_bytes)
    except GoogleError as exc:
        if exc.kind == "too_large":
            _settle(run, source, stored, DOC_UNSUPPORTED, "too_large")
            return None
        if exc.kind in PERMANENT_DRIVE_ERRORS:
            _settle(run, source, stored, DOC_UNSUPPORTED, "no_access")
            return None
        raise
    try:
        return extract_text(method, data)
    except ExtractionError as exc:
        _settle(run, source, stored, DOC_UNREADABLE, str(exc))
        return None


def _index_source(run: _Run, source: SourceItem, stored: dict | None) -> None:
    """Algorithm 2 step 5: content -> text -> chunks -> embeddings -> upsert -> version save."""
    if source.unsupported_reason:
        _settle(run, source, stored, DOC_UNSUPPORTED, source.unsupported_reason)
        return
    text = _load_text(run, source, stored)
    if text is None:
        return
    chunks = split_into_chunks(text, run.settings.chunk_size, run.settings.chunk_overlap)
    if not chunks:
        _settle(run, source, stored, DOC_EMPTY, "no_text")
        return

    vectors = run.store.embed_passages(chunks)
    ref = _doc_ref(run.course["_id"], source.source_key)
    version = source.version_hash[:12]
    base_metadata = {
        "course_id": str(run.course["_id"]),
        "gcr_course_id": run.course.get("gcr_course_id", ""),
        "source_id": source.source_id,
        "source_key": source.source_key,
        "source_type": source.source_type,
        "title": source.title,
        "version": version,
    }
    if source.link:
        base_metadata["link"] = source.link
    records = [
        VectorRecord(f"{ref}:{version}:{i}", values, {**base_metadata, "chunk_index": i, "text": chunk})
        for i, (chunk, values) in enumerate(zip(chunks, vectors, strict=True))
    ]
    run.store.upsert(run.namespace, records)  # naye pehle, phir purane mitte hain: beech mein course khali nahi
    new_ids = [r.id for r in records]
    stale = [vid for vid in (stored or {}).get("vector_ids") or [] if vid not in set(new_ids)]
    if stale:
        run.store.delete(run.namespace, stale)
    _save_document(run, source, status=DOC_INDEXED, vector_ids=new_ids, reason=None)
    run.result.indexed += 1


def _became_supported(stored: dict) -> bool:
    """Pehle file type ki wajah se unsupported tha (reason = MIME type) aur ab wo type index hota hai (DOCX/PPTX)."""
    return stored.get("status") == DOC_UNSUPPORTED and extraction_method(stored.get("reason")) is not None


def _should_process(source: SourceItem, stored: dict | None) -> bool:
    """UT-05: version wahi aur pichli baar settle ho chuka ho to dobara process nahi.

    Exception: jo file type pehle unsupported tha aur ab support hota hai, wo ek dafa dobara process hota hai
    (TBD-02 extension); baaki unchanged sources ko haath nahi lagta.
    """
    if stored is None:
        return True
    if _became_supported(stored):
        return True
    return not (stored.get("status") in SETTLED_DOC_STATES and stored.get("version_hash") == source.version_hash)


def _in_slow_retry(stored: dict | None) -> bool:
    """TBD-01: baar baar fail hone wala source 6 ghante mein sirf ek dafa dobara try hota hai."""
    if not stored or stored.get("status") != DOC_FAILED:
        return False
    if int(stored.get("attempts", 0)) < SLOW_RETRY_AFTER_ATTEMPTS or not stored.get("last_error_at"):
        return False
    return as_utc(stored["last_error_at"]) > utcnow() - SLOW_RETRY_INTERVAL


def _process_source(run: _Run, source: SourceItem, stored: dict | None) -> None:
    """Ek source ko compare/process karta hai; temporary errors failure ban kar record hote hain."""
    if not _should_process(source, stored):
        run.result.unchanged += 1
        return
    if _in_slow_retry(stored):
        run.fail(stored.get("error_category") or "google_unavailable")
        return
    if source.fetch_error:
        _record_failure(run, source, google_error_category(source.fetch_error))
        return
    try:
        _index_source(run, source, stored)
    except GoogleError as exc:
        _record_failure(run, source, google_error_category(exc.kind))
    except VectorStoreError:
        _record_failure(run, source, "vector_store_unavailable")


def _remove_missing(run: _Run, current_keys: set[str]) -> None:
    """Classroom se hat chuke sources ke vectors aur records mitata hai (BR-02: purana content na bache)."""
    for doc in run.db.documents.find({"course_id": run.course["_id"], "source_key": {"$nin": list(current_keys)}}):
        try:
            if doc.get("vector_ids"):
                run.store.delete(run.namespace, doc["vector_ids"])
        except VectorStoreError:
            run.fail("vector_store_unavailable")
            continue
        run.db.documents.delete_one({"_id": doc["_id"]})
        run.result.removed += 1


# ---------------------------------------------------------------- public entry points


def sync_course(
    db: Database, settings: Settings, google: GoogleClient, store: VectorStore, course: dict, access_token: str
) -> CourseSyncResult:
    """UC-08 / Algorithm 2: ek course ki incremental sync. Lease na mile to status 'busy' (kuch nahi hota)."""
    course_id = course["_id"]
    result = CourseSyncResult(course_id=str(course_id), status="busy")
    if not _acquire_lease(db, course_id):
        return result
    run = _Run(db, settings, google, store, course, access_token, uuid.uuid4().hex, result)
    started = utcnow()
    try:
        coursework = google.list_coursework(access_token, course["gcr_course_id"])
        sources = collect_source_items(google, access_token, course["gcr_course_id"], coursework)
        # FR-032 (M-08): assignment status; is ka masla knowledge-base sync ko fail nahi karta
        refresh_assignments(db, google, access_token, course, coursework)
        stored = {d["source_key"]: d for d in db.documents.find({"course_id": course_id})}
        for source in sources:
            _process_source(run, source, stored.get(source.source_key))
        _remove_missing(run, {s.source_key for s in sources})
    except GoogleError as exc:
        run.fail(google_error_category(exc.kind))
    except VectorStoreError:
        run.fail("vector_store_unavailable")
    except Exception:  # noqa: BLE001 - a bug must never leave the course stuck in "syncing" (NFR-03)
        logger.exception("Sync crashed for course %s (run %s)", course_id, run.run_id)
        run.fail("internal_error")

    result.error_category = run.errors[0] if run.errors else None
    result.status = "failed" if run.errors else "success"
    _finish_course(db, course_id, result.error_category)
    db.sync_runs.insert_one(
        {
            "run_id": run.run_id,
            "course_id": course_id,
            "user_id": course["user_id"],
            "started_at": started,
            "finished_at": utcnow(),
            "status": result.status,
            "error_category": result.error_category,
            "counts": {
                "indexed": result.indexed,
                "unchanged": result.unchanged,
                "skipped": result.skipped,
                "removed": result.removed,
                "failed": result.failed,
            },
        }
    )
    if result.status == "failed":
        logger.warning("Sync failed for course %s (run %s): %s", course_id, run.run_id, result.error_category)
    return result


def sync_user_courses(
    db: Database,
    settings: Settings,
    google: GoogleClient,
    store: VectorStore,
    user_id: ObjectId,
    course_ids: list[ObjectId] | None = None,
) -> list[CourseSyncResult]:
    """User ke (ya diye gaye) active, visible courses sync karta hai. Google disconnect ho to kuch nahi (UC-14)."""
    connection = db.google_connections.find_one({"user_id": user_id}, {"status": 1})
    if connection is None or connection.get("status") == "disconnected":
        return []
    # Hide class: hidden courses kabhi sync nahi hote (indexed data rehta hai)
    query: dict = {"user_id": user_id, "status": "active", "hidden": {"$ne": True}}
    if course_ids is not None:
        query["_id"] = {"$in": course_ids}
    courses = list(db.courses.find(query))
    results: list[CourseSyncResult] = []
    for course in courses:
        try:
            token = get_valid_access_token(db, settings, google, user_id)
        except AppError as exc:
            if exc.error == "google_not_connected":
                return results
            category = "google_reauth_required" if exc.error == "google_reauth_required" else "google_unavailable"
            remaining = [c["_id"] for c in courses if str(c["_id"]) not in {r.course_id for r in results}]
            mark_courses_failed(db, remaining, category)
            results.extend(CourseSyncResult(str(cid), "failed", error_category=category) for cid in remaining)
            return results
        results.append(sync_course(db, settings, google, store, course, token))
    return results


def run_sync_cycle(db: Database, settings: Settings, google: GoogleClient, store: VectorStore) -> dict[str, int]:
    """FR-011 polling cycle: har connected user ke wo courses jin ki baari aa chuki hai (interval guzar chuka).

    Ek user ka masla doosre users ko nahi rokta. Ginti wapas deta hai (logs ke liye).
    """
    due_before = utcnow() - timedelta(minutes=settings.sync_interval_minutes) + timedelta(minutes=1)
    summary = {"users": 0, "courses": 0, "failed": 0}
    for connection in list(db.google_connections.find({"status": {"$in": ["active", "reauth_required"]}})):
        user_id = connection["user_id"]
        due = [
            c["_id"]
            for c in db.courses.find(
                {
                    "user_id": user_id,
                    "status": "active",
                    "hidden": {"$ne": True},
                    "$or": [{"last_sync_attempt_at": None}, {"last_sync_attempt_at": {"$lte": due_before}}],
                },
                {"_id": 1},
            )
        ]
        if not due:
            continue
        summary["users"] += 1
        try:
            results = sync_user_courses(db, settings, google, store, user_id, due)
        except Exception:  # noqa: BLE001 - one user's problem must not stop the cycle
            logger.exception("Sync cycle failed for one user")
            summary["failed"] += len(due)
            continue
        summary["courses"] += len(results)
        summary["failed"] += sum(1 for r in results if r.status == "failed")
    return summary


def course_document_counts(db: Database, course_id: ObjectId) -> dict[str, int]:
    """API-09: course ke documents ki ginti (indexed / failed / skipped)."""
    counts = {"indexed": 0, "failed": 0, "skipped": 0}
    for doc in db.documents.find({"course_id": course_id}, {"status": 1}):
        status = doc.get("status")
        if status == DOC_INDEXED:
            counts["indexed"] += 1
        elif status == DOC_FAILED:
            counts["failed"] += 1
        else:
            counts["skipped"] += 1
    return counts


def delete_knowledge_base(ctx: DeletionContext) -> None:
    """FR-004: user ke saare course namespaces (Pinecone), documents aur sync logs mitata hai.

    Vectors hon aur Pinecone configured na ho to error, takay step retry queue mein jaye (kuch chhoot na jaye).
    """
    db = ctx.db
    has_vectors = db.documents.count_documents({"user_id": ctx.user_id, "vector_ids.0": {"$exists": True}}) > 0
    if has_vectors:
        if ctx.vector_store is None:
            raise RuntimeError("vector store not configured")
        for course_id in db.documents.distinct("course_id", {"user_id": ctx.user_id}):
            ctx.vector_store.delete_namespace(course_namespace(str(course_id)))
    db.documents.delete_many({"user_id": ctx.user_id})
    db.sync_runs.delete_many({"user_id": ctx.user_id})
    db.assignments.delete_many({"user_id": ctx.user_id})  # M-08 assignment status (FR-004)


register_data_step(DeletionStep("knowledge_base", delete_knowledge_base))
