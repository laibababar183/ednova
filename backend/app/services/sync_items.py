"""Turn Google Classroom items into indexable sources with versions (FR-011, Algorithm 2 steps 2-3, BR-02).

Each material / assignment / announcement gives one "text" source (title + description) plus one
source per attachment. `version_hash` is built from metadata only (GCR updateTime, Drive modifiedTime and
md5Checksum), so unchanged content is detected without downloading it (UT-05).
"""

import hashlib
import json
from dataclasses import dataclass

from app.integrations.google_client import GoogleClient, GoogleError

SOURCE_MATERIAL = "material"
SOURCE_ASSIGNMENT = "assignment"
SOURCE_ANNOUNCEMENT = "announcement"

# Drive errors that will not go away on retry: file deleted or no access for this user (BR-02)
PERMANENT_DRIVE_ERRORS = {"not_found", "forbidden"}


@dataclass
class SourceItem:
    """Index hone wali ek cheez: item ka apna text ya us ki ek attachment."""

    source_key: str
    source_type: str
    source_id: str
    title: str
    version_hash: str
    link: str | None = None
    text: str | None = None
    drive_file_id: str | None = None
    mime_type: str | None = None
    unsupported_reason: str | None = None
    fetch_error: str | None = None  # Drive metadata ka temporary error (GoogleError kind)


def make_hash(*parts: object) -> str:
    """Diye gaye hisson ka stable SHA-256 (version_hash)."""
    return hashlib.sha256(json.dumps(parts, sort_keys=True, default=str).encode()).hexdigest()


def _is_visible(item: dict) -> bool:
    """Sirf published items (draft/deleted kabhi index nahi hote, BR-02)."""
    return item.get("state", "PUBLISHED") == "PUBLISHED"


def _item_text(source_type: str, item: dict) -> tuple[str, str]:
    """Item ka (title, text): assignment ke saath due date bhi, announcement ka title uske text se."""
    if source_type == SOURCE_ANNOUNCEMENT:
        text = (item.get("text") or "").strip()
        first_line = text.splitlines()[0] if text else ""
        return (first_line[:80] or "Announcement"), text
    title = (item.get("title") or "").strip() or ("Assignment" if source_type == SOURCE_ASSIGNMENT else "Material")
    parts = [title, (item.get("description") or "").strip()]
    due = item.get("dueDate")
    if source_type == SOURCE_ASSIGNMENT and due:
        parts.append(f"Due date: {due.get('year')}-{due.get('month', 0):02d}-{due.get('day', 0):02d}")
    return title, "\n\n".join(p for p in parts if p)


def _attachment_sources(
    client: GoogleClient, access_token: str, source_type: str, item: dict, item_key: str
) -> list[SourceItem]:
    """Item ki attachments: Drive file ka version Drive metadata se; link/video/form 'unsupported'."""
    sources: list[SourceItem] = []
    item_id = str(item.get("id", ""))
    for material in item.get("materials") or []:
        if "driveFile" in material:
            drive = (material["driveFile"] or {}).get("driveFile") or {}
            file_id = str(drive.get("id", ""))
            if not file_id:
                continue
            key = f"{item_key}:drive:{file_id}"
            title = drive.get("title") or "Drive file"
            link = drive.get("alternateLink")
            try:
                meta = client.get_drive_file(access_token, file_id)
            except GoogleError as exc:
                if exc.kind in PERMANENT_DRIVE_ERRORS:
                    sources.append(
                        SourceItem(
                            key,
                            source_type,
                            item_id,
                            title,
                            make_hash(key, "no_access"),
                            link,
                            drive_file_id=file_id,
                            unsupported_reason="no_access",
                        )
                    )
                else:
                    sources.append(
                        SourceItem(
                            key, source_type, item_id, title, "", link, drive_file_id=file_id, fetch_error=exc.kind
                        )
                    )
                continue
            mime = meta.get("mimeType")
            version = make_hash(key, mime, meta.get("modifiedTime"), meta.get("md5Checksum"))
            sources.append(
                SourceItem(
                    key,
                    source_type,
                    item_id,
                    meta.get("name") or title,
                    version,
                    meta.get("webViewLink") or link,
                    drive_file_id=file_id,
                    mime_type=mime,
                )
            )
            continue
        for kind, url_field in (("link", "url"), ("youtubeVideo", "alternateLink"), ("form", "formUrl")):
            if kind in material:
                obj = material[kind] or {}
                url = obj.get(url_field) or obj.get("alternateLink") or ""
                key = f"{item_key}:{kind}:{make_hash(url)[:12]}"
                sources.append(
                    SourceItem(
                        key,
                        source_type,
                        item_id,
                        obj.get("title") or url or kind,
                        make_hash(key, url),
                        url or None,
                        unsupported_reason=kind,
                    )
                )
                break
    return sources


def collect_source_items(
    client: GoogleClient, access_token: str, gcr_course_id: str, coursework: list[dict] | None = None
) -> list[SourceItem]:
    """Algorithm 2 step 2: course ke saare authorized items aur attachments (metadata + version).

    `coursework` pehle se mangwaya ho (M-08 assignment status bhi wahi list istemal karta hai) to dobara
    Google ko call nahi hoti.

    Listing ka koi bhi GoogleError upar jata hai (poora course us cycle mein fail); attachment ke
    temporary errors sirf us source par `fetch_error` ban kar aate hain.
    """
    listings = (
        (SOURCE_MATERIAL, client.list_course_materials(access_token, gcr_course_id)),
        (
            SOURCE_ASSIGNMENT,
            coursework if coursework is not None else client.list_coursework(access_token, gcr_course_id),
        ),
        (SOURCE_ANNOUNCEMENT, client.list_announcements(access_token, gcr_course_id)),
    )
    sources: dict[str, SourceItem] = {}
    for source_type, items in listings:
        for item in items:
            item_id = str(item.get("id", ""))
            if not item_id or not _is_visible(item):
                continue
            item_key = f"{source_type}:{item_id}"
            title, text = _item_text(source_type, item)
            version = make_hash(item_key, item.get("updateTime"), text)
            sources[item_key] = SourceItem(
                item_key, source_type, item_id, title, version, item.get("alternateLink"), text=text
            )
            for source in _attachment_sources(client, access_token, source_type, item, item_key):
                sources[source.source_key] = source
    return list(sources.values())
