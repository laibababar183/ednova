"""M-01 step 1: the in-memory retrieval fake behaves like a per-course namespace search (BR-04, UT-04 groundwork)."""

from tests.fakes import FakeVectorStore


def test_fake_query_stays_inside_namespace() -> None:
    """Course B ka unique phrase Course A ki search mein kabhi nahi aata."""
    store = FakeVectorStore()
    store.add_chunks("course_a", [("Week 1", "Layered architecture separates presentation and data")])
    store.add_chunks("course_b", [("Secret", "Zebra protocol unique phrase for course B only")])
    matches = store.query("course_a", store.embed_query("zebra protocol unique phrase"), top_k=5)
    assert all("Zebra" not in m.metadata["text"] for m in matches)
    assert store.queries == [("course_a", "zebra protocol unique phrase")]


def test_fake_scores_by_word_overlap_and_sorts() -> None:
    """Zyada milte words = zyada score; top_k tak hi."""
    store = FakeVectorStore()
    store.add_chunks(
        "ns", [("A", "mvc model view controller"), ("B", "model only"), ("C", "unrelated text"), ("D", "view")]
    )
    matches = store.query("ns", store.embed_query("model view controller"), top_k=2)
    assert [m.metadata["title"] for m in matches] == ["A", "B"]
    assert matches[0].score == 1.0 and 0 < matches[1].score < 1


def test_fake_fetch_by_ids() -> None:
    """Fetch sirf usi namespace se, IDs ki tarteeb mein."""
    store = FakeVectorStore()
    store.add_chunks("ns", [("A", "one"), ("B", "two")])
    assert [m.metadata["title"] for m in store.fetch("ns", ["v2", "v1", "nope"])] == ["B", "A"]
    assert store.fetch("other", ["v1"]) == []
