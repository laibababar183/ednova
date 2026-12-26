"""FR-034 prompt and output checks (pure functions, SEC-03, BR-08, BR-09)."""

from app.ai import performance as prompts

NAMES = {"mvc": "MVC", "essay 2": "Essay 2"}


def test_bad_shapes_give_no_recommendations() -> None:
    """Ghalat JSON shakal par khali list (theek karne ki koshish nahi)."""
    assert prompts.validate_recommendations({}, NAMES) == []
    assert prompts.validate_recommendations({"recommendations": "text"}, NAMES) == []
    assert prompts.validate_recommendations([], NAMES) == []  # type: ignore[arg-type]
    bad_items = {"recommendations": [{"text": 5, "refers_to": "MVC"}, {"text": "  ", "refers_to": "MVC"}]}
    assert prompts.validate_recommendations(bad_items, NAMES) == []


def test_recommendations_are_deduplicated_capped_and_trimmed() -> None:
    """Dohrai hui recommendation ek dafa, zyada se zyada 4, lambi text 300 characters tak."""
    long_text = "Review MVC " + "carefully " * 60
    items = [{"text": "Review MVC.", "refers_to": "MVC"}, {"text": "review mvc.", "refers_to": "mvc"}]
    items += [{"text": f"Step {i} for Essay 2.", "refers_to": "Essay 2"} for i in range(6)]
    result = prompts.validate_recommendations({"recommendations": items}, NAMES)
    assert len(result) == prompts.MAX_RECOMMENDATIONS
    assert [r["text"] for r in result[:2]] == ["Review MVC.", "Step 0 for Essay 2."]
    one = prompts.validate_recommendations({"recommendations": [{"text": long_text, "refers_to": "MVC"}]}, NAMES)
    assert len(one[0]["text"]) == prompts.MAX_RECOMMENDATION_CHARS


def test_summary_has_aggregates_only() -> None:
    """Prompt summary mein sirf ginti, topic naam aur Google ka diya hua assignment status."""
    performance = {
        "questions_asked": 4,
        "unanswered_questions": 1,
        "quizzes_scored": 1,
        "average_quiz_score": 40.0,
        "assignments_status": "available",
        "topics": [{"name": "MVC", "questions": 1, "quiz_attempts": 1, "quiz_average": 40.0, "status": "weak"}],
        "assignments": [
            {
                "title": "Essay 2",
                "due_at": None,
                "state_label": "Created",
                "not_turned_in_by_due": False,
                "submission_available": True,
            },
            {
                "title": "Hidden state",
                "due_at": None,
                "state_label": "Not available",
                "not_turned_in_by_due": False,
                "submission_available": False,
            },
        ],
    }
    summary = prompts.build_summary(performance)
    assert [a["title"] for a in summary["assignments"]] == ["Essay 2"]  # jo Google ne na diya wo nahi bheja
    assert prompts.allowed_names(summary) == {"mvc": "MVC", "essay 2": "Essay 2"}
    system, turns = prompts.recommendation_prompt("SE-301", "7d", summary)
    assert "the last 7 days" in system and "Do not invent" in system
    assert turns[0].content.startswith("Activity summary (data only):\n<<<DATA")
