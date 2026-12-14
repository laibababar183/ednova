"""M-03 step 2: text extraction and chunking (FR-010, Algorithm 2 steps 5b-5c, TBD-02/TBD-03 decisions)."""

import pytest

from app.ai.chunking import split_into_chunks
from app.ai.extraction import (
    GOOGLE_DOC,
    GOOGLE_SLIDES,
    PDF,
    ExtractionError,
    clean_text,
    extract_text,
    extraction_method,
    text_from_pdf,
)
from tests.fakes import make_pdf


@pytest.mark.parametrize(
    ("mime", "method"),
    [
        (GOOGLE_DOC, "export"),
        (GOOGLE_SLIDES, "export"),
        (PDF, "pdf"),
        ("text/plain", "text"),
        ("text/markdown", "text"),
        ("image/png", None),
        ("video/mp4", None),
        ("application/vnd.google-apps.spreadsheet", None),
        ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", None),
        (None, None),
    ],
)
def test_supported_file_types(mime: str | None, method: str | None) -> None:
    """TBD-02 faisla: sirf Docs, Slides, PDF aur text index hote hain; baqi 'unsupported'."""
    assert extraction_method(mime) == method


def test_pdf_text_from_every_page() -> None:
    """PDF ke saare pages ka text nikalta hai."""
    text = text_from_pdf(make_pdf("Unit 1 Software Architecture", "Unit 2 Design Patterns"))
    assert "Unit 1 Software Architecture" in text
    assert "Unit 2 Design Patterns" in text


def test_corrupt_pdf_is_unreadable() -> None:
    """Kharab PDF par ExtractionError (sync isay 'unreadable' likhegi, failure nahi)."""
    with pytest.raises(ExtractionError):
        text_from_pdf(b"%PDF-1.4 this is not really a pdf")


def test_scanned_style_pdf_gives_empty_text() -> None:
    """Text layer ke baghair PDF (jaise scan) se khali text milta hai; OCR nahi hota."""
    assert extract_text("pdf", make_pdf("")) == ""


def test_text_files_are_decoded_and_cleaned() -> None:
    """UTF-8 BOM, null characters aur fazool khali lines saaf ho jati hain."""
    raw = "﻿Lecture   notes\x00\r\n\r\n\r\n\r\nSecond   para  ".encode()
    assert extract_text("text", raw) == "Lecture notes\n\nSecond para"


def test_invalid_utf8_does_not_crash() -> None:
    """Ghalat bytes par crash nahi; replace character aa jata hai."""
    assert "notes" in extract_text("text", b"notes \xff\xfe end")


def test_clean_text_keeps_paragraph_breaks() -> None:
    """Paragraph ka farq (ek khali line) bacha rehta hai."""
    assert clean_text("a\n\nb\nc") == "a\n\nb\nc"


def test_chunks_respect_size_and_overlap() -> None:
    """TBD-03: chunk size se bara koi chunk nahi aur pas-pas ke chunks mein overlap hota hai."""
    text = " ".join(f"word{i}" for i in range(600))
    chunks = split_into_chunks(text, chunk_size=200, chunk_overlap=40)
    assert len(chunks) > 1
    assert all(len(chunk) <= 200 for chunk in chunks)
    first_tail = chunks[0].split()[-1]
    assert first_tail in chunks[1]


def test_short_text_is_one_chunk_and_empty_is_none() -> None:
    """Chhota text ek hi chunk; khali text se koi chunk nahi."""
    assert split_into_chunks("Short announcement.", 1000, 150) == ["Short announcement."]
    assert split_into_chunks("   \n ", 1000, 150) == []


def test_chunks_prefer_paragraph_boundaries() -> None:
    """Paragraph ki hadd par toota jata hai, beech jumle mein nahi (jab mumkin ho)."""
    text = ("A" * 80 + ". ") * 3 + "\n\n" + ("B" * 80 + ". ") * 3
    chunks = split_into_chunks(text, chunk_size=300, chunk_overlap=0)
    assert chunks[0].startswith("A") and chunks[-1].startswith("B")
    assert not any("A" in c and "B" in c for c in chunks)
