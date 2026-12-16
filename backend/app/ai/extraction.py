"""Readable text from course files (FR-010, Algorithm 2 step 5b, TBD-02 decision).

Supported (decided for TBD-02, extended with DOCX/PPTX on user approval): Google Docs and Slides (exported as
text/plain), PDF, Word (.docx), PowerPoint (.pptx), plain text/markdown.
Everything else (images, video, Sheets, Forms, old .doc/.ppt, links) is recorded as "unsupported", not failed.
Scanned PDFs have no text layer and no OCR is done, so they end up "empty".
"""

import io
import logging
import re
import zipfile
from collections.abc import Iterable, Iterator
from typing import Any, Literal

from docx import Document as open_docx
from docx.opc.exceptions import PackageNotFoundError as DocxPackageError
from docx.table import Table as DocxTable
from lxml.etree import XMLSyntaxError
from pptx import Presentation as open_pptx
from pptx.exc import PackageNotFoundError as PptxPackageError
from pptx.shapes.group import GroupShape
from pypdf import PdfReader
from pypdf.errors import PdfReadError

logger = logging.getLogger("ednova")

GOOGLE_DOC = "application/vnd.google-apps.document"
GOOGLE_SLIDES = "application/vnd.google-apps.presentation"
PDF = "application/pdf"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
TEXT_TYPES = {"text/plain", "text/markdown"}
EXPORT_MIME = "text/plain"

Method = Literal["export", "pdf", "docx", "pptx", "text"]

# Office files kharab/ghalat hon to ye errors aate hain; sab "unreadable" bante hain
OFFICE_ERRORS = (
    DocxPackageError,
    PptxPackageError,
    zipfile.BadZipFile,
    XMLSyntaxError,
    KeyError,
    ValueError,
    TypeError,
    AttributeError,
    OSError,
)


class ExtractionError(Exception):
    """File kharab ya password-protected hai; dobara koshish se bhi text nahi niklega ('unreadable')."""


def extraction_method(mime_type: str | None) -> Method | None:
    """MIME type se text nikalne ka tareeqa: Google export, PDF/DOCX/PPTX parse, ya seedha text. None = unsupported."""
    if mime_type in (GOOGLE_DOC, GOOGLE_SLIDES):
        return "export"
    if mime_type == PDF:
        return "pdf"
    if mime_type == DOCX:
        return "docx"
    if mime_type == PPTX:
        return "pptx"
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


def _row_text(cells: list[str]) -> str:
    """Table row ke cells ' | ' se jorta hai; merged cells (lagataar same text) sirf ek dafa."""
    unique: list[str] = []
    for cell in cells:
        cell = cell.strip()
        if cell and (not unique or unique[-1] != cell):
            unique.append(cell)
    return " | ".join(unique)


def _docx_table_text(table: DocxTable) -> str:
    """Word table ka text, har row ek line."""
    return "\n".join(_row_text([cell.text for cell in row.cells]) for row in table.rows)


def text_from_docx(data: bytes) -> str:
    """Word (.docx) ke paragraphs aur tables document ki tarteeb se; kharab file par ExtractionError."""
    try:
        document = open_docx(io.BytesIO(data))
        parts = [
            _docx_table_text(block) if isinstance(block, DocxTable) else block.text
            for block in document.iter_inner_content()
        ]
    except OFFICE_ERRORS as exc:
        logger.info("DOCX could not be parsed: %s", type(exc).__name__)
        raise ExtractionError("unreadable_docx") from exc
    return "\n".join(parts)


def _pptx_shape_texts(shapes: Iterable[Any]) -> Iterator[str]:
    """Slide ki shapes ka text: text boxes, tables, aur group ke andar ki shapes bhi."""
    for shape in shapes:
        if isinstance(shape, GroupShape):
            yield from _pptx_shape_texts(shape.shapes)
        elif getattr(shape, "has_text_frame", False) and shape.has_text_frame:
            yield shape.text_frame.text
        elif getattr(shape, "has_table", False) and shape.has_table:
            yield "\n".join(_row_text([cell.text for cell in row.cells]) for row in shape.table.rows)


def text_from_pptx(data: bytes) -> str:
    """PowerPoint (.pptx): har slide ka text aur speaker notes ("Slide N" heading); kharab file = ExtractionError."""
    try:
        presentation = open_pptx(io.BytesIO(data))
        slides: list[str] = []
        for number, slide in enumerate(presentation.slides, start=1):
            texts = [t for t in _pptx_shape_texts(slide.shapes) if t.strip()]
            if slide.has_notes_slide:
                notes = slide.notes_slide.notes_text_frame
                if notes is not None and notes.text.strip():
                    texts.append(f"Notes: {notes.text}")
            if texts:
                slides.append(f"Slide {number}\n" + "\n".join(texts))
    except OFFICE_ERRORS as exc:
        logger.info("PPTX could not be parsed: %s", type(exc).__name__)
        raise ExtractionError("unreadable_pptx") from exc
    return "\n\n".join(slides)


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
    readers = {"pdf": text_from_pdf, "docx": text_from_docx, "pptx": text_from_pptx}
    raw = readers.get(method, text_from_bytes)(data)
    return clean_text(raw)
