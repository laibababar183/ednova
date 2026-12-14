"""Knowledge-base sync schemas and status vocabulary (FR-012, API-09, Figure 4.6 state diagram).

Course `sync_status` maps onto the SRS state diagram (Figure 4.6):
- pending  = Connected, first sync not finished yet
- syncing  = Polling / DetectingChanges / Indexing
- success  = UpToDate
- failed   = SyncFailed (previous last_synced_at is kept, BR-05)
"""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel

SyncStatus = Literal["pending", "syncing", "success", "failed"]

# Document record states. Only "failed" blocks a successful sync; the others are final for that version.
DOC_INDEXED = "indexed"
DOC_FAILED = "failed"  # temporary problem (Google/Pinecone/network), retried next cycle
DOC_UNSUPPORTED = "unsupported"  # file type we do not index (TBD-02 decision)
DOC_EMPTY = "empty"  # no readable text (e.g. scanned PDF without OCR)
DOC_UNREADABLE = "unreadable"  # corrupt/protected file; retrying will not help
SETTLED_DOC_STATES = {DOC_INDEXED, DOC_UNSUPPORTED, DOC_EMPTY, DOC_UNREADABLE}

# FR-012 acceptance: "failures are distinguishable". Category is stored; message is what users see (NFR-11).
SYNC_ERROR_MESSAGES: dict[str, str] = {
    "google_reauth_required": "Google access expired. Please reconnect your Google account.",
    "google_scope_missing": "EDNOVA does not have permission to read this course. Please reconnect Google.",
    "google_quota_exceeded": "Google Classroom is busy right now. EDNOVA will try again automatically.",
    "google_unavailable": "Google Classroom could not be reached. EDNOVA will try again automatically.",
    "vector_store_unavailable": "Course content could not be saved for search. EDNOVA will try again automatically.",
    "internal_error": "Something went wrong while updating this course. EDNOVA will try again automatically.",
}


def sync_error_message(category: str | None) -> str | None:
    """Error category ka user-friendly message; category na ho to None."""
    if not category:
        return None
    return SYNC_ERROR_MESSAGES.get(category, SYNC_ERROR_MESSAGES["internal_error"])


class DocumentCounts(BaseModel):
    """Course ke documents kis haal mein hain (dashboard par dikhane ke liye)."""

    indexed: int = 0
    failed: int = 0
    skipped: int = 0


class SyncStatusResponse(BaseModel):
    """API-09 ka jawab: course ki sync halat aur aakhri kamyab sync ka waqt (FR-012)."""

    course_id: str
    status: SyncStatus
    last_successful_sync: datetime | None = None
    last_attempt_at: datetime | None = None
    error_category: str | None = None
    error_message: str | None = None
    documents: DocumentCounts


class SyncStartResponse(BaseModel):
    """Manual "Sync now" ka jawab (202)."""

    course_id: str
    status: SyncStatus
    message: str
