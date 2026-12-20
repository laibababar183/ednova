"""M-03 step 3: Pinecone adapter with a fake SDK object, so no network or real key (FR-010, BR-04, NFR-04)."""

from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from starlette.requests import Request

from app.core.errors import ServiceNotConfigured
from app.integrations.vector_store import (
    EMBED_BATCH_SIZE,
    PineconeVectorStore,
    VectorRecord,
    VectorStoreError,
    course_namespace,
    get_optional_vector_store,
    get_vector_store,
)
from tests.conftest import make_settings

SETTINGS = make_settings(pinecone_api_key="test-pinecone-key", pinecone_index="ednova-test")


class RateLimitException(Exception):
    """Pinecone SDK ki isi naam wali exception jaisi."""


class NotFoundException(Exception):
    """Pinecone SDK ki isi naam wali exception jaisi."""


class FakeIndex:
    """Pinecone Index ki jagah: calls record karta hai."""

    def __init__(self) -> None:
        self.upserts: list[tuple[str, list[dict]]] = []
        self.deletes: list[dict] = []
        self.delete_error: Exception | None = None
        self.query_calls: list[dict] = []
        self.query_error: Exception | None = None
        self.fetch_calls: list[dict] = []
        self.stored: dict[str, dict] = {}

    def query(self, **kwargs) -> SimpleNamespace:
        if self.query_error:
            raise self.query_error
        self.query_calls.append(kwargs)
        return SimpleNamespace(
            matches=[
                SimpleNamespace(id="v1", score=0.82, metadata={"text": "MVC splits concerns", "title": "Week 3"}),
                SimpleNamespace(id="v2", score=None, metadata=None),
            ]
        )

    def fetch(self, ids: list[str], namespace: str) -> SimpleNamespace:
        self.fetch_calls.append({"ids": list(ids), "namespace": namespace})
        found = {i: SimpleNamespace(metadata=self.stored[i]) for i in ids if i in self.stored}
        return SimpleNamespace(vectors=found)

    def upsert(self, vectors: list[dict], namespace: str) -> None:
        self.upserts.append((namespace, vectors))

    def delete(self, **kwargs) -> None:
        if self.delete_error:
            raise self.delete_error
        self.deletes.append(kwargs)


class FakePinecone:
    """Pinecone client ki jagah: has_index/create_index/Index/inference.embed."""

    def __init__(self, exists: bool = True) -> None:
        self.exists = exists
        self.created: list[dict] = []
        self.index = FakeIndex()
        self.embed_calls: list[dict] = []
        self.embed_error: Exception | None = None
        self.inference = SimpleNamespace(embed=self._embed)

    def has_index(self, name: str) -> bool:
        return self.exists

    def create_index(self, **kwargs) -> None:
        self.created.append(kwargs)
        self.exists = True

    def Index(self, name: str) -> FakeIndex:  # noqa: N802 - Pinecone SDK ka naam
        return self.index

    def _embed(self, model: str, inputs: list[str], parameters: dict) -> SimpleNamespace:
        if self.embed_error:
            raise self.embed_error
        self.embed_calls.append({"model": model, "inputs": list(inputs), "parameters": parameters})
        return SimpleNamespace(data=[SimpleNamespace(values=[0.1, 0.2]) for _ in inputs])


def test_requires_api_key() -> None:
    """PINECONE_API_KEY na ho to 503 service-not-configured."""
    with pytest.raises(ServiceNotConfigured):
        PineconeVectorStore(make_settings())


def test_namespace_is_per_course() -> None:
    """BR-04: har course ka alag namespace."""
    assert course_namespace("abc") == "course_abc"
    assert course_namespace("abc") != course_namespace("abd")


def test_embeddings_use_decided_model_in_batches_of_96() -> None:
    """llama-text-embed-v2, input_type=passage; 200 texts = 3 calls (96 + 96 + 8)."""
    pc = FakePinecone()
    vectors = PineconeVectorStore(SETTINGS, client=pc).embed_passages([f"t{i}" for i in range(200)])
    assert len(vectors) == 200
    assert [len(c["inputs"]) for c in pc.embed_calls] == [EMBED_BATCH_SIZE, EMBED_BATCH_SIZE, 8]
    assert pc.embed_calls[0]["model"] == "llama-text-embed-v2"
    assert pc.embed_calls[0]["parameters"]["input_type"] == "passage"


def test_missing_index_is_created_serverless_with_1024_dims() -> None:
    """Index na ho to cosine, 1024-dim serverless index banta hai; ho to dobara nahi."""
    pc = FakePinecone(exists=False)
    store = PineconeVectorStore(SETTINGS, client=pc)
    store.upsert("course_1", [VectorRecord("v1", [0.1], {"course_id": "1"})])
    store.upsert("course_1", [VectorRecord("v2", [0.1], {"course_id": "1"})])
    assert len(pc.created) == 1
    created = pc.created[0]
    assert (created["name"], created["dimension"], created["metric"]) == ("ednova-test", 1024, "cosine")


def test_upsert_keeps_metadata_and_namespace() -> None:
    """FR-010: har vector course/source metadata ke saath sahi namespace mein jata hai."""
    pc = FakePinecone()
    record = VectorRecord("d1:v1:0", [0.5], {"course_id": "c1", "source_id": "m1", "text": "hello"})
    PineconeVectorStore(SETTINGS, client=pc).upsert("course_c1", [record])
    namespace, vectors = pc.index.upserts[0]
    assert namespace == "course_c1"
    assert vectors == [{"id": "d1:v1:0", "values": [0.5], "metadata": record.metadata}]


def test_upsert_batches_of_100() -> None:
    """Bari upsert 100-100 ke tukron mein jati hai."""
    pc = FakePinecone()
    records = [VectorRecord(f"v{i}", [0.1]) for i in range(250)]
    PineconeVectorStore(SETTINGS, client=pc).upsert("ns", records)
    assert [len(v) for _, v in pc.index.upserts] == [100, 100, 50]


def test_delete_ids_and_skip_empty() -> None:
    """IDs mitti hain; khali list par Pinecone call hi nahi hoti."""
    pc = FakePinecone()
    store = PineconeVectorStore(SETTINGS, client=pc)
    store.delete("ns", [])
    store.delete("ns", ["a", "b"])
    assert pc.index.deletes == [{"ids": ["a", "b"], "namespace": "ns"}]


def test_delete_missing_namespace_is_ok() -> None:
    """Namespace pehle se na ho (NotFound) to deletion kamyab samjhi jati hai."""
    pc = FakePinecone()
    pc.index.delete_error = NotFoundException()
    PineconeVectorStore(SETTINGS, client=pc).delete_namespace("course_x")


def test_errors_become_vector_store_errors_without_details(caplog: pytest.LogCaptureFixture) -> None:
    """Rate limit ka kind milta hai; provider ka message log nahi hota (NFR-11)."""
    pc = FakePinecone()
    pc.embed_error = RateLimitException("secret detail from provider")
    with pytest.raises(VectorStoreError) as info:
        PineconeVectorStore(SETTINGS, client=pc).embed_passages(["x"])
    assert info.value.kind == "rate_limited"
    assert "secret detail" not in caplog.text

    pc.embed_error = ConnectionError("boom")
    with pytest.raises(VectorStoreError) as info:
        PineconeVectorStore(SETTINGS, client=pc).embed_passages(["x"])
    assert info.value.kind == "unavailable"


def _request_for(settings) -> Request:
    """Dependency test ke liye app.state wala nakli request."""
    app = FastAPI()
    app.state.settings = settings
    return Request({"type": "http", "app": app})


def test_dependencies_cache_store_and_handle_missing_key() -> None:
    """Store app par cache hota hai; key na ho to optional dependency None deti hai."""
    request = _request_for(SETTINGS)
    request.app.state.vector_store = sentinel = object()
    assert get_vector_store(request) is sentinel

    missing = _request_for(make_settings())
    assert get_optional_vector_store(missing) is None
    with pytest.raises(ServiceNotConfigured):
        get_vector_store(missing)


# ---------------------------------------------------------------- M-01 retrieval (FR-006, BR-04)


def test_query_embedding_uses_query_input_type() -> None:
    """Fig 4.3 step 10: sawal ki embedding input_type=query se (passages se alag)."""
    pc = FakePinecone()
    store = PineconeVectorStore(SETTINGS, client=pc)
    assert store.embed_query("What is MVC?") == [0.1, 0.2]
    call = pc.embed_calls[0]
    assert call["inputs"] == ["What is MVC?"]
    assert call["parameters"] == {"input_type": "query", "truncate": "END"}


def test_query_searches_only_the_given_namespace() -> None:
    """BR-04: search ka namespace wahi jo diya gaya; metadata ke saath top_k matches."""
    pc = FakePinecone()
    store = PineconeVectorStore(SETTINGS, client=pc)
    matches = store.query(course_namespace("c1"), [0.1, 0.2], top_k=6)
    assert pc.index.query_calls == [
        {"namespace": "course_c1", "vector": [0.1, 0.2], "top_k": 6, "include_metadata": True}
    ]
    assert matches[0].id == "v1" and matches[0].score == 0.82
    assert matches[0].metadata["title"] == "Week 3"
    assert matches[1].score == 0.0 and matches[1].metadata == {}


def test_fetch_keeps_order_skips_missing_and_batches() -> None:
    """UC-07 2a: document ke chunks IDs ki tarteeb se; jo na mile wo chhod diya; 100-100 ke batches."""
    pc = FakePinecone()
    pc.index.stored = {f"id{i}": {"text": f"chunk {i}"} for i in range(150)}
    store = PineconeVectorStore(SETTINGS, client=pc)
    ids = [f"id{i}" for i in range(149, -1, -1)] + ["missing"]
    result = store.fetch("course_c1", ids)
    assert [m.id for m in result] == [f"id{i}" for i in range(149, -1, -1)]
    assert [len(c["ids"]) for c in pc.index.fetch_calls] == [100, 51]
    assert {c["namespace"] for c in pc.index.fetch_calls} == {"course_c1"}
    assert store.fetch("course_c1", []) == []


def test_query_errors_become_vector_store_errors() -> None:
    """Search ka error VectorStoreError(kind) banta hai."""
    pc = FakePinecone()
    pc.index.query_error = RateLimitException("slow down")
    store = PineconeVectorStore(SETTINGS, client=pc)
    with pytest.raises(VectorStoreError) as info:
        store.query("course_c1", [0.1], top_k=3)
    assert info.value.kind == "rate_limited"
