"""In-memory fake of the Google client so tests never call Google or need real keys."""

import io
import re
from datetime import timedelta
from urllib.parse import urlencode

from docx import Document
from pptx import Presentation
from pptx.util import Inches

from app.core.db import utcnow
from app.integrations.google_client import CLASSROOM_SCOPES, GoogleError, GoogleProfile, GoogleTokens
from app.integrations.llm import ChatTurn, LLMError
from app.integrations.vector_store import VectorMatch, VectorRecord, VectorStoreError


class FakeGoogleClient:
    """GoogleClient jaisa hi interface; har cheez test se control hoti hai aur calls record hoti hain."""

    def __init__(self) -> None:
        """Default: verified profile, poore Classroom scopes, koi course nahi, koi error nahi."""
        self.profile = GoogleProfile(sub="google-sub-1", email="student1@example.com", email_verified=True, name="Ali")
        self.granted_scopes: list[str] = list(CLASSROOM_SCOPES)
        self.return_refresh_token = True
        self.courses: list[dict] = []
        self.exchange_error: GoogleError | None = None
        self.refresh_error: GoogleError | None = None
        self.revoke_error: GoogleError | None = None
        self.list_error: GoogleError | None = None
        self.revoked: list[str] = []
        self.refresh_calls = 0
        self.access_tokens_seen: list[str] = []
        self._counter = 0
        # M-03: course content, keyed by GCR course ID; Drive files keyed by file ID
        self.materials: dict[str, list[dict]] = {}
        self.coursework: dict[str, list[dict]] = {}
        self.announcements: dict[str, list[dict]] = {}
        self.drive_files: dict[str, dict] = {}
        self.content_error: GoogleError | None = None
        self.drive_meta_errors: dict[str, GoogleError] = {}
        self.download_errors: dict[str, GoogleError] = {}
        self.downloads: list[str] = []
        # M-08: student ki apni submissions, GCR course ID ke hisaab se; error sirf submissions par
        self.submissions: dict[str, list[dict]] = {}
        self.submissions_error: GoogleError | None = None
        self.submission_calls: list[str] = []

    def _next_token(self, prefix: str) -> str:
        """Har baar naya fake token string banata hai."""
        self._counter += 1
        return f"{prefix}-{self._counter}"

    def authorization_url(self, scopes: list[str], state: str) -> str:
        """Fake consent URL jis mein scopes aur state dikhte hain."""
        return "https://accounts.google.test/auth?" + urlencode({"scope": " ".join(scopes), "state": state})

    def exchange_code(self, code: str) -> GoogleTokens:
        """Fake tokens deta hai, ya set kiya hua error."""
        if self.exchange_error:
            raise self.exchange_error
        return GoogleTokens(
            access_token=self._next_token("fake-access"),
            refresh_token=self._next_token("fake-refresh") if self.return_refresh_token else None,
            expires_at=utcnow() + timedelta(hours=1),
            scopes=list(self.granted_scopes),
        )

    def refresh(self, refresh_token: str) -> GoogleTokens:
        """Refresh call record karta hai aur naya access token deta hai."""
        self.refresh_calls += 1
        if self.refresh_error:
            raise self.refresh_error
        return GoogleTokens(
            access_token=self._next_token("fake-access"),
            refresh_token=None,
            expires_at=utcnow() + timedelta(hours=1),
            scopes=list(self.granted_scopes),
        )

    def revoke(self, token: str) -> None:
        """Revoke ko record karta hai, ya error deta hai."""
        if self.revoke_error:
            raise self.revoke_error
        self.revoked.append(token)

    def fetch_profile(self, access_token: str) -> GoogleProfile:
        """Set ki hui profile deta hai."""
        return self.profile

    def list_courses(self, access_token: str) -> list[dict]:
        """Set kiye hue courses deta hai aur istemal hua token record karta hai."""
        self.access_tokens_seen.append(access_token)
        if self.list_error:
            raise self.list_error
        return list(self.courses)

    def _content(self, store: dict[str, list[dict]], course_id: str) -> list[dict]:
        """Course content deta hai, ya set kiya hua listing error (jaise GCR timeout, UT-06)."""
        if self.content_error:
            raise self.content_error
        return [dict(item) for item in store.get(course_id, [])]

    def list_course_materials(self, access_token: str, course_id: str) -> list[dict]:
        """Set kiye hue materials."""
        return self._content(self.materials, course_id)

    def list_coursework(self, access_token: str, course_id: str) -> list[dict]:
        """Set kiye hue assignments."""
        return self._content(self.coursework, course_id)

    def list_announcements(self, access_token: str, course_id: str) -> list[dict]:
        """Set kiye hue announcements."""
        return self._content(self.announcements, course_id)

    def list_my_submissions(self, access_token: str, course_id: str) -> list[dict]:
        """Set ki hui submissions, ya set kiya hua error (jaise 403 jab Google submissions na de)."""
        self.submission_calls.append(course_id)
        if self.submissions_error:
            raise self.submissions_error
        return self._content(self.submissions, course_id)

    def add_drive_file(
        self, file_id: str, name: str, mime_type: str, content: bytes, modified: str = "2026-12-01T10:00:00Z"
    ) -> dict:
        """Fake Drive file banata hai aur item ki `materials` mein lagane wala attachment deta hai."""
        self.drive_files[file_id] = {
            "meta": {"id": file_id, "name": name, "mimeType": mime_type, "modifiedTime": modified},
            "content": content,
        }
        return {"driveFile": {"driveFile": {"id": file_id, "title": name, "alternateLink": f"https://drive/{file_id}"}}}

    def get_drive_file(self, access_token: str, file_id: str) -> dict:
        """Drive metadata; file na ho to not_found."""
        if file_id in self.drive_meta_errors:
            raise self.drive_meta_errors[file_id]
        if file_id not in self.drive_files:
            raise GoogleError("not_found", 404)
        return dict(self.drive_files[file_id]["meta"])

    def download_drive_file(self, access_token: str, file_id: str, max_bytes: int) -> bytes:
        """File content; size limit ya set kiya hua error."""
        return self._file_bytes(file_id, max_bytes)

    def export_drive_file(self, access_token: str, file_id: str, mime_type: str, max_bytes: int) -> bytes:
        """Google Doc/Slides ka text export (fake mein wahi content)."""
        return self._file_bytes(file_id, max_bytes)

    def _file_bytes(self, file_id: str, max_bytes: int) -> bytes:
        """Download/export ka mushtarka hissa: error, not_found, too_large, phir content."""
        self.downloads.append(file_id)
        if file_id in self.download_errors:
            raise self.download_errors[file_id]
        if file_id not in self.drive_files:
            raise GoogleError("not_found", 404)
        content = self.drive_files[file_id]["content"]
        if len(content) > max_bytes:
            raise GoogleError("too_large")
        return content


def make_pdf(*pages: str) -> bytes:
    """Test ke liye asli (chhota) PDF banata hai; har argument ek page ka text hai (sirf ASCII)."""
    objects: list[bytes] = []
    page_ids = [3 + i * 2 for i in range(len(pages))]
    font_id = 3 + len(pages) * 2
    objects.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    kids = " ".join(f"{pid} 0 R" for pid in page_ids)
    objects.append(f"<< /Type /Pages /Kids [{kids}] /Count {len(pages)} >>".encode())
    for pid, text in zip(page_ids, pages, strict=True):
        safe = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        stream = f"BT /F1 12 Tf 72 720 Td ({safe}) Tj ET".encode()
        objects.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents {pid + 1} 0 R "
            f"/Resources << /Font << /F1 {font_id} 0 R >> >> >>".encode()
        )
        objects.append(b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream")
    objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")

    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n".encode() + body + b"\nendobj\n"
    xref_at = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    out += b"".join(f"{offset:010d} 00000 n \n".encode() for offset in offsets)
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_at}\n%%EOF\n".encode()
    return bytes(out)


def make_docx(*paragraphs: str, table: list[list[str]] | None = None) -> bytes:
    """Test ke liye asli (chhoti) Word .docx file: paragraphs, aur chahein to aakhir mein ek table."""
    document = Document()
    for text in paragraphs:
        document.add_paragraph(text)
    if table:
        grid = document.add_table(rows=len(table), cols=len(table[0]))
        for r, row in enumerate(table):
            for c, value in enumerate(row):
                grid.cell(r, c).text = value
    out = io.BytesIO()
    document.save(out)
    return out.getvalue()


def make_pptx(
    slides: list[tuple[str, str]], notes: dict[int, str] | None = None, table: list[list[str]] | None = None
) -> bytes:
    """Test ke liye asli .pptx: har (title, body) ek slide; notes {slide_index: text}; table pehli slide par."""
    presentation = Presentation()
    layout = presentation.slide_layouts[1]  # Title and Content
    for index, (title, body) in enumerate(slides):
        slide = presentation.slides.add_slide(layout)
        slide.shapes.title.text = title
        slide.placeholders[1].text = body
        if notes and index in notes:
            slide.notes_slide.notes_text_frame.text = notes[index]
        if table and index == 0:
            shape = slide.shapes.add_table(len(table), len(table[0]), Inches(1), Inches(4), Inches(6), Inches(1))
            for r, row in enumerate(table):
                for c, value in enumerate(row):
                    shape.table.cell(r, c).text = value
    out = io.BytesIO()
    presentation.save(out)
    return out.getvalue()


class FakeVectorStore:
    """In-memory VectorStore: namespaces, embed calls aur errors test se control hote hain (Pinecone ki jagah)."""

    def __init__(self) -> None:
        """Khali store; koi error set nahi."""
        self.namespaces: dict[str, dict[str, VectorRecord]] = {}
        self.embedded_texts: list[str] = []
        self.embed_error: VectorStoreError | None = None
        self.upsert_error: VectorStoreError | None = None
        self.delete_error: VectorStoreError | None = None
        self.query_error: VectorStoreError | None = None
        self.queries: list[tuple[str, str]] = []  # (namespace, sawal ka text)
        self._query_texts: dict[tuple[float, ...], str] = {}

    def embed_passages(self, texts: list[str]) -> list[list[float]]:
        """Har text ka chhota deterministic vector; embed hue texts record hote hain (UT-05 check)."""
        if self.embed_error:
            raise self.embed_error
        self.embedded_texts.extend(texts)
        return [[float(len(t)), float(sum(map(ord, t)) % 997), 1.0] for t in texts]

    def upsert(self, namespace: str, records: list[VectorRecord]) -> None:
        """Records namespace mein rakhta hai."""
        if self.upsert_error:
            raise self.upsert_error
        space = self.namespaces.setdefault(namespace, {})
        for record in records:
            space[record.id] = record

    def delete(self, namespace: str, ids: list[str]) -> None:
        """Diye gaye IDs mitata hai."""
        if self.delete_error:
            raise self.delete_error
        for vector_id in ids:
            self.namespaces.get(namespace, {}).pop(vector_id, None)

    def delete_namespace(self, namespace: str) -> None:
        """Poora namespace mitata hai."""
        if self.delete_error:
            raise self.delete_error
        self.namespaces.pop(namespace, None)

    def texts(self, namespace: str) -> list[str]:
        """Namespace ke saare chunk texts (assertions ke liye)."""
        return [r.metadata.get("text", "") for r in self.namespaces.get(namespace, {}).values()]

    def embed_query(self, text: str) -> list[float]:
        """Sawal ka fake vector; vector se sawal ka text yaad rakha jata hai takay query() score kar sake."""
        if self.embed_error:
            raise self.embed_error
        vector = [float(len(self._query_texts) + 1), float(len(text)), 7.0]
        self._query_texts[tuple(vector)] = text
        return vector

    def query(self, namespace: str, vector: list[float], top_k: int) -> list[VectorMatch]:
        """Sirf diye gaye namespace mein word-overlap score (sawal ke kitne words chunk mein hain, 0..1)."""
        if self.query_error:
            raise self.query_error
        text = self._query_texts.get(tuple(vector), "")
        self.queries.append((namespace, text))
        words = {w for w in _words(text) if len(w) > 2}
        matches = []
        for record in self.namespaces.get(namespace, {}).values():
            chunk_words = set(_words(record.metadata.get("text", "")))
            score = len(words & chunk_words) / len(words) if words else 0.0
            matches.append(VectorMatch(record.id, round(score, 4), dict(record.metadata)))
        matches.sort(key=lambda m: (-m.score, m.id))
        return matches[:top_k]

    def fetch(self, namespace: str, ids: list[str]) -> list[VectorMatch]:
        """IDs ke records (sirf usi namespace se), diye gaye order mein."""
        if self.query_error:
            raise self.query_error
        space = self.namespaces.get(namespace, {})
        return [VectorMatch(i, 0.0, dict(space[i].metadata)) for i in ids if i in space]

    def add_chunks(self, namespace: str, chunks: list[tuple[str, str]], **metadata) -> None:
        """Test ke liye seedha chunks daalta hai: [(source_title, text)], har chunk ka metadata bhi."""
        space = self.namespaces.setdefault(namespace, {})
        for title, text in chunks:
            vector_id = f"v{len(space) + 1}"
            meta = {"title": title, "text": text, "source_id": f"src-{title}", "source_key": f"material:{title}"}
            space[vector_id] = VectorRecord(vector_id, [1.0], {**meta, **metadata})


def _words(text: str) -> list[str]:
    """Lowercase alphanumeric words (fake scoring ke liye)."""
    return re.findall(r"[a-z0-9]+", text.lower())


class FakeLLM:
    """LLMClient ki jagah: calls record karta hai; jawab/JSON/error test se set hote hain."""

    def __init__(self) -> None:
        """Default jawab ek fixed grounded text; koi error nahi."""
        self.calls: list[dict] = []
        self.replies: list[str] = []
        self.json_replies: list[dict] = []
        self.default_reply = "Grounded answer from course material [1]."
        self.error: LLMError | None = None

    def _record(self, kind: str, system: str, turns: list[ChatTurn], max_tokens: int | None) -> None:
        """Call ka record (system prompt, turns) assertions ke liye."""
        if self.error:
            raise self.error
        self.calls.append({"kind": kind, "system": system, "turns": list(turns), "max_tokens": max_tokens})

    def complete(self, system: str, turns: list[ChatTurn], max_tokens: int | None = None) -> str:
        """Agla set kiya hua jawab, warna default."""
        self._record("text", system, turns, max_tokens)
        return self.replies.pop(0) if self.replies else self.default_reply

    def complete_json(self, system: str, turns: list[ChatTurn], max_tokens: int | None = None) -> dict:
        """Agla set kiya hua JSON jawab; na ho to invalid_output."""
        self._record("json", system, turns, max_tokens)
        if not self.json_replies:
            raise LLMError("invalid_output")
        return self.json_replies.pop(0)

    def prompt_text(self, index: int = -1) -> str:
        """Kisi call ka poora prompt (system + turns) ek string mein."""
        call = self.calls[index]
        return call["system"] + "\n" + "\n".join(t.content for t in call["turns"])
