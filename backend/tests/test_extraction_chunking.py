"""M-03 step 2: text extraction and chunking (FR-010, Algorithm 2 steps 5b-5c, TBD-02/TBD-03 decisions)."""

import io

import pytest
from docx import Document
from pptx import Presentation
from pptx.util import Inches

from app.ai.chunking import split_into_chunks
from app.ai.extraction import (
    DOCX,
    GOOGLE_DOC,
    GOOGLE_SLIDES,
    PDF,
    PPTX,
    ExtractionError,
    clean_text,
    extract_text,
    extraction_method,
    text_from_docx,
    text_from_pdf,
    text_from_pptx,
)
from tests.fakes import make_docx, make_pdf, make_pptx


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
        (DOCX, "docx"),
        (PPTX, "pptx"),
        ("application/msword", None),
        ("application/vnd.ms-powerpoint", None),
        (None, None),
    ],
)
def test_supported_file_types(mime: str | None, method: str | None) -> None:
    """TBD-02 faisla: Docs, Slides, PDF, DOCX, PPTX, text index hote; baqi 'unsupported' (.doc/.ppt bhi)."""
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


def test_docx_paragraphs_and_tables_in_order() -> None:
    """Word file ke paragraphs aur table rows document ki tarteeb mein nikalte hain."""
    data = make_docx(
        "Chapter 3 Requirements Engineering",
        "Elicitation techniques include interviews",
        table=[["Technique", "Use"], ["Survey", "Large groups"]],
    )
    text = extract_text("docx", data)
    assert text.index("Chapter 3") < text.index("Elicitation") < text.index("Survey | Large groups")
    assert "Technique | Use" in text


def test_docx_merged_cells_are_not_repeated() -> None:
    """Merged table cells ka text ek hi dafa aata hai."""
    document = Document()
    grid = document.add_table(rows=1, cols=3)
    grid.cell(0, 0).merge(grid.cell(0, 1)).text = "Merged header"
    grid.cell(0, 2).text = "Other"
    out = io.BytesIO()
    document.save(out)
    assert text_from_docx(out.getvalue()).count("Merged header") == 1


def test_pptx_slides_tables_and_notes() -> None:
    """PowerPoint: har slide ka title/body 'Slide N' ke saath, table rows aur speaker notes bhi."""
    data = make_pptx(
        [("Software Process Models", "Waterfall and Spiral"), ("Agile", "Scrum sprints")],
        notes={1: "Explain daily standup"},
        table=[["Model", "Risk"], ["Spiral", "Low"]],
    )
    text = extract_text("pptx", data)
    assert text.index("Slide 1") < text.index("Waterfall and Spiral") < text.index("Slide 2")
    assert "Spiral | Low" in text
    assert "Notes: Explain daily standup" in text


def test_pptx_group_shapes_are_read() -> None:
    """Group ke andar wali text boxes ka text bhi aata hai."""
    presentation = Presentation()
    slide = presentation.slides.add_slide(presentation.slide_layouts[6])  # blank
    group = slide.shapes.add_group_shape()
    group.shapes.add_textbox(Inches(1), Inches(1), Inches(3), Inches(1)).text_frame.text = "Grouped diagram label"
    out = io.BytesIO()
    presentation.save(out)
    assert "Grouped diagram label" in text_from_pptx(out.getvalue())


@pytest.mark.parametrize("reader", [text_from_docx, text_from_pptx])
@pytest.mark.parametrize("data", [b"not an office file", b"PK\x03\x04 broken zip", b""])
def test_corrupt_office_files_are_unreadable(reader, data: bytes) -> None:
    """Kharab DOCX/PPTX par ExtractionError (sync 'unreadable' likhti hai, crash/failure nahi)."""
    with pytest.raises(ExtractionError):
        reader(data)


def test_pptx_bytes_given_as_docx_are_unreadable() -> None:
    """Ghalat MIME (pptx ko docx bata diya) ho to bhi crash nahi, sirf ExtractionError."""
    with pytest.raises(ExtractionError):
        text_from_docx(make_pptx([("Title", "Body")]))


def test_empty_presentation_gives_empty_text() -> None:
    """Sirf tasveeron wali / khali slides se khali text (sync isay 'empty' likhegi)."""
    presentation = Presentation()
    presentation.slides.add_slide(presentation.slide_layouts[6])
    out = io.BytesIO()
    presentation.save(out)
    assert extract_text("pptx", out.getvalue()) == ""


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
