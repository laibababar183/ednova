"""M-03 step 1: settings, indexes and status vocabulary (FR-010..FR-012, SRS 4.4, TBD-01/02/03 decisions)."""

import pytest
from pymongo.errors import DuplicateKeyError

from app.core.config import Settings
from app.models.sync import SYNC_ERROR_MESSAGES, sync_error_message
from tests.conftest import make_db, make_settings


def test_decided_sync_defaults() -> None:
    """Manzoor shuda defaults: 30 min polling, 1000/150 chunks, 20 MB, llama-text-embed-v2 (1024)."""
    settings = Settings(_env_file=None)
    assert settings.sync_enabled is True
    assert settings.sync_interval_minutes == 30
    assert (settings.chunk_size, settings.chunk_overlap) == (1000, 150)
    assert settings.max_file_mb == 20
    assert settings.manual_sync_cooldown_minutes == 5
    assert (settings.embedding_model, settings.embedding_dimension) == ("llama-text-embed-v2", 1024)


def test_test_settings_keep_scheduler_off() -> None:
    """Tests mein background scheduler band rehna chahiye."""
    assert make_settings().sync_enabled is False
    assert make_settings(sync_enabled=True).sync_enabled is True


def test_document_source_key_is_unique_per_course() -> None:
    """SRS 4.4: document source/version key par unique index, taake sync idempotent rahe."""
    db = make_db()
    db.documents.insert_one({"course_id": "c1", "source_key": "material:1"})
    db.documents.insert_one({"course_id": "c2", "source_key": "material:1"})  # doosra course: allowed
    with pytest.raises(DuplicateKeyError):
        db.documents.insert_one({"course_id": "c1", "source_key": "material:1"})


def test_sync_runs_expire_after_30_days() -> None:
    """sync_runs log 30 din baad TTL se khud mit jata hai."""
    info = make_db().sync_runs.index_information()
    ttl = [v for v in info.values() if v.get("expireAfterSeconds")]
    assert ttl and ttl[0]["expireAfterSeconds"] == 30 * 24 * 60 * 60


def test_error_messages_are_generic() -> None:
    """NFR-11: user ko sirf generic message; anjaan category par bhi generic message."""
    assert sync_error_message(None) is None
    assert sync_error_message("google_reauth_required") == SYNC_ERROR_MESSAGES["google_reauth_required"]
    assert sync_error_message("something_new") == SYNC_ERROR_MESSAGES["internal_error"]
    for message in SYNC_ERROR_MESSAGES.values():
        assert "Traceback" not in message and "http" not in message
