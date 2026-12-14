"""Overlapping text chunks for embedding (FR-010, Algorithm 2 step 5c, TBD-03 decision: 1000 chars / 150 overlap)."""

from langchain_text_splitters import RecursiveCharacterTextSplitter


def split_into_chunks(text: str, chunk_size: int, chunk_overlap: int) -> list[str]:
    """Text ko paragraph/line/sentence ki hadd par overlapping chunks mein todta hai; khali chunks nikal deta hai."""
    if not text.strip():
        return []
    splitter = RecursiveCharacterTextSplitter(
        chunk_size=chunk_size,
        chunk_overlap=chunk_overlap,
        separators=["\n\n", "\n", ". ", " ", ""],
    )
    return [chunk.strip() for chunk in splitter.split_text(text) if chunk.strip()]
