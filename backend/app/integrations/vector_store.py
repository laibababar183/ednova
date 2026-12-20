"""Embeddings, vector storage and retrieval on Pinecone (FR-006, FR-010, BR-04, SRS 2.3: per-course namespaces).

Decided: embeddings come from Pinecone Inference (`llama-text-embed-v2`, 1024 dims), so the same
PINECONE_API_KEY covers both. Tests replace this with `FakeVectorStore` (tests/fakes.py).
Errors are mapped to VectorStoreError; provider messages and keys are never logged (NFR-04, NFR-11).
"""

import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Protocol, TypeVar

from fastapi import Request

from app.core.config import Settings
from app.core.errors import ServiceNotConfigured

logger = logging.getLogger("ednova")

# Pinecone limits: llama-text-embed-v2 takes up to 96 inputs per embed call
EMBED_BATCH_SIZE = 96
UPSERT_BATCH_SIZE = 100
DELETE_BATCH_SIZE = 1000
FETCH_BATCH_SIZE = 100

T = TypeVar("T")


class VectorStoreError(Exception):
    """Pinecone ka masla. `kind`: rate_limited, unauthorized, unavailable."""

    def __init__(self, kind: str) -> None:
        super().__init__(kind)
        self.kind = kind


@dataclass
class VectorRecord:
    """Ek chunk ka vector aur uska metadata (course_id, source_id, version, text ...)."""

    id: str
    values: list[float]
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass
class VectorMatch:
    """Search ka ek nateeja: chunk ka id, similarity score (cosine) aur metadata."""

    id: str
    score: float
    metadata: dict[str, Any] = field(default_factory=dict)


class VectorStore(Protocol):
    """Sync aur RAG ko yahi chahiye; asli (Pinecone) aur fake dono yahi methods dete hain."""

    def embed_passages(self, texts: list[str]) -> list[list[float]]:
        """Course content ke chunks ki embeddings (input_type=passage)."""

    def upsert(self, namespace: str, records: list[VectorRecord]) -> None:
        """Vectors ko course ke namespace mein likhta hai."""

    def delete(self, namespace: str, ids: list[str]) -> None:
        """Diye gaye vector IDs mitata hai."""

    def delete_namespace(self, namespace: str) -> None:
        """Poora course namespace mitata hai (account/data deletion)."""

    def embed_query(self, text: str) -> list[float]:
        """Student ke sawal ki embedding (input_type=query)."""

    def query(self, namespace: str, vector: list[float], top_k: int) -> list[VectorMatch]:
        """BR-04: sirf diye gaye course namespace mein sab se milte julte top_k chunks."""

    def fetch(self, namespace: str, ids: list[str]) -> list[VectorMatch]:
        """Diye gaye IDs ke chunks (metadata ke saath) usi namespace se; score 0."""


def course_namespace(course_id: str) -> str:
    """BR-04/FR-010: har EDNOVA course ka apna namespace (decided: per user-course record)."""
    return f"course_{course_id}"


def _batches(items: list[T], size: int) -> list[list[T]]:
    """List ko `size` ke tukron mein todta hai."""
    return [items[i : i + size] for i in range(0, len(items), size)]


def _error_kind(exc: Exception) -> str:
    """Pinecone exception ki class se error kind (message nahi parhte, us mein details ho sakti hain)."""
    name = type(exc).__name__
    if name == "RateLimitException":
        return "rate_limited"
    if name in ("UnauthorizedException", "ForbiddenException", "PineconeApiKeyError"):
        return "unauthorized"
    return "unavailable"


class PineconeVectorStore:
    """Asli Pinecone store. Index pehli zaroorat par check hota hai aur na ho to ban jata hai."""

    def __init__(self, settings: Settings, client: Any | None = None) -> None:
        """PINECONE_API_KEY zaroori hai; na ho to 503 (service not configured)."""
        if not settings.pinecone_api_key:
            raise ServiceNotConfigured("pinecone")
        if client is None:
            from pinecone import Pinecone  # import yahan, takay tests mein SDK load na ho

            client = Pinecone(api_key=settings.pinecone_api_key)
        self._pc = client
        self._settings = settings
        self._index: Any | None = None

    def _call(self, action: str, fn: Callable[[], T]) -> T:
        """Pinecone call chalata hai aur har error ko VectorStoreError banata hai (sirf class ka naam log)."""
        try:
            return fn()
        except VectorStoreError:
            raise
        except Exception as exc:  # noqa: BLE001 - SDK/network errors vary; all become VectorStoreError
            kind = _error_kind(exc)
            logger.warning("Pinecone %s failed: %s (%s)", action, type(exc).__name__, kind)
            raise VectorStoreError(kind) from exc

    def _get_index(self) -> Any:
        """Index handle deta hai; index maujood na ho to serverless index banata hai (cosine, 1024 dims)."""
        if self._index is None:
            settings = self._settings

            def open_index() -> Any:
                if not self._pc.has_index(settings.pinecone_index):
                    from pinecone import ServerlessSpec

                    self._pc.create_index(
                        name=settings.pinecone_index,
                        dimension=settings.embedding_dimension,
                        metric="cosine",
                        spec=ServerlessSpec(cloud=settings.pinecone_cloud, region=settings.pinecone_region),
                    )
                return self._pc.Index(settings.pinecone_index)

            self._index = self._call("open index", open_index)
        return self._index

    def embed_passages(self, texts: list[str]) -> list[list[float]]:
        """Algorithm 2 step 5d: 96-96 ke batches mein embeddings banata hai."""
        vectors: list[list[float]] = []
        for batch in _batches(texts, EMBED_BATCH_SIZE):
            result = self._call(
                "embed",
                lambda batch=batch: self._pc.inference.embed(
                    model=self._settings.embedding_model,
                    inputs=batch,
                    parameters={"input_type": "passage", "truncate": "END"},
                ),
            )
            values = [list(item.values) for item in result.data]
            if len(values) != len(batch):
                raise VectorStoreError("unavailable")
            vectors.extend(values)
        return vectors

    def embed_query(self, text: str) -> list[float]:
        """Algorithm 1 step 3 / Fig 4.3 step 10: sawal ki embedding (input_type=query)."""
        result = self._call(
            "embed query",
            lambda: self._pc.inference.embed(
                model=self._settings.embedding_model,
                inputs=[text],
                parameters={"input_type": "query", "truncate": "END"},
            ),
        )
        if len(result.data) != 1:
            raise VectorStoreError("unavailable")
        return list(result.data[0].values)

    def query(self, namespace: str, vector: list[float], top_k: int) -> list[VectorMatch]:
        """Algorithm 1 step 3, BR-04: search sirf is course ke namespace mein (doosre course ka data yahan nahi)."""
        index = self._get_index()
        result = self._call(
            "query",
            lambda: index.query(namespace=namespace, vector=vector, top_k=top_k, include_metadata=True),
        )
        return [VectorMatch(str(m.id), float(m.score or 0.0), dict(m.metadata or {})) for m in (result.matches or [])]

    def fetch(self, namespace: str, ids: list[str]) -> list[VectorMatch]:
        """UC-07 2a: ek document ke chunks unke IDs se (sirf usi namespace se); jo ID na mile wo chhod diya jata hai."""
        if not ids:
            return []
        index = self._get_index()
        found: dict[str, VectorMatch] = {}
        for batch in _batches(ids, FETCH_BATCH_SIZE):
            result = self._call("fetch", lambda batch=batch: index.fetch(ids=batch, namespace=namespace))
            for vector_id, vector in (result.vectors or {}).items():
                found[str(vector_id)] = VectorMatch(str(vector_id), 0.0, dict(vector.metadata or {}))
        return [found[i] for i in ids if i in found]

    def upsert(self, namespace: str, records: list[VectorRecord]) -> None:
        """Algorithm 2 step 5e: vectors metadata ke saath course namespace mein (100-100 ke batches)."""
        index = self._get_index()
        for batch in _batches(records, UPSERT_BATCH_SIZE):
            payload = [{"id": r.id, "values": r.values, "metadata": r.metadata} for r in batch]
            self._call("upsert", lambda payload=payload: index.upsert(vectors=payload, namespace=namespace))

    def delete(self, namespace: str, ids: list[str]) -> None:
        """Purane/hataye gaye documents ke vectors mitata hai."""
        if not ids:
            return
        index = self._get_index()
        for batch in _batches(ids, DELETE_BATCH_SIZE):
            self._call("delete", lambda batch=batch: index.delete(ids=batch, namespace=namespace))

    def delete_namespace(self, namespace: str) -> None:
        """Poora namespace mitata hai; namespace pehle se na ho to kuch nahi (NotFound theek hai)."""
        index = self._get_index()

        def run() -> None:
            try:
                index.delete(delete_all=True, namespace=namespace)
            except Exception as exc:
                if type(exc).__name__ != "NotFoundException":
                    raise

        self._call("delete namespace", run)


def build_vector_store(settings: Settings) -> VectorStore:
    """Settings se asli store banata hai (scheduler jaise background kaam ke liye)."""
    return PineconeVectorStore(settings)


def get_vector_store(request: Request) -> VectorStore:
    """FastAPI dependency: app ka ek hi (cached) Pinecone store. Keys na hon to 503. Tests override karte hain."""
    store = getattr(request.app.state, "vector_store", None)
    if store is None:
        store = build_vector_store(request.app.state.settings)
        request.app.state.vector_store = store
    return store


def get_optional_vector_store(request: Request) -> VectorStore | None:
    """Pinecone keys na hon to None (jaise account deletion, jo Pinecone ke baghair bhi chalni chahiye)."""
    try:
        return get_vector_store(request)
    except ServiceNotConfigured:
        return None
