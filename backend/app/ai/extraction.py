"""Readable text from course files (FR-010, Algorithm 2 step 5b, TBD-02 decision).

Supported (decided for TBD-02): Google Docs and Slides (exported as text/plain), PDF, plain text/markdown.
Everything else (images, video, Sheets, Forms, DOCX/PPTX, links) is recorded as "unsupported", not failed.
Scanned PDFs have no text layer and no OCR is done, so they end up "empty".
"""

import io
import logging
import re
from typing import Literal

from pypdf import PdfReader
from pypdf.errors import PdfReadError

logger = logging.getLogger("ednova")

GOOGLE_DOC = "application/vnd.google-apps.document"
GOOGLE_SLIDES = "application/vnd.google-apps.presentation"
PDF = "application/pdf"
TEXT_TYPES = {"text/plain", "text/markdown"}
EXPORT_MIME = "text/plain"

Method = Literal["export", "pdf", "text"]


class ExtractionError(Exception):
    """File kharab ya password-protected hai; dobara koshish se bhi text nahi niklega ('unreadable')."""


def extraction_method(mime_type: str | None) -> Method | None:
    """MIME type se batata hai text kaise niklega: Google export, PDF parse, ya seedha text. None = unsupported."""
    if mime_type in (GOOGLE_DOC, GOOGLE_SLIDES):
        return "export"
    if mime_type == PDF:
        return "pdf"
    if mime_type in TEXT_TYPES:
        return "text"
    return None


def text_from_pdf(data: bytes) -> str:
    """PDF ke har page ka text jorta hai; kharab/locked PDF par ExtractionError."""
    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted and not reader.decrypt(""):
            raise ExtractionError("encrypted_pdf")
        pages = [page.extract_text() or "" for page in reader.pages]
    except ExtractionError:
        raise
    except (PdfReadError, ValueError, KeyError, TypeError, OSError) as exc:
        logger.info("PDF could not be parsed: %s", type(exc).__name__)
        raise ExtractionError("unreadable_pdf") from exc
    return "\n\n".join(pages)


def text_from_bytes(data: bytes) -> str:
    """Text file ke bytes ko string banata hai (UTF-8; ghalat bytes ko replace kar deta hai)."""
    return data.decode("utf-8-sig", errors="replace")


def clean_text(text: str) -> str:
    """Null characters hatata hai, har line ke aage/peeche ki khali jagah aur 2 se zyada khali lines kam karta hai."""
    text = text.replace("\x00", "").replace("\r\n", "\n").replace("\r", "\n")
    lines = [re.sub(r"[ \t\f\v]+", " ", line).strip() for line in text.split("\n")]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def extract_text(method: Method, data: bytes) -> str:
    """Download/export hue bytes se saaf text deta hai (Algorithm 2 step 5b)."""
    raw = text_from_pdf(data) if method == "pdf" else text_from_bytes(data)
    return clean_text(raw)
