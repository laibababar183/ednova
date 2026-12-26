"""Performance dashboard endpoints (M-08: API-14, FR-031..FR-035, UC-13, NFR-05).

API-14 is in the SRS. The recommendations POST is an addition (user approved) so the Groq call (FR-034)
is separate from reading metrics: opening the dashboard costs no LLM call and a Groq failure never hides
the metrics. Both check that the course belongs to the signed-in user; hidden courses get 409.
"""

from typing import Annotated

from fastapi import APIRouter, Depends

from app.core.deps import CurrentUser, DbDep, SettingsDep
from app.core.rate_limit import check_rate_limit
from app.integrations.llm import LLMClient, get_optional_llm
from app.models.performance import PerformanceOut, PerformanceRange, RecommendationRequest, RecommendationsOut
from app.services import course_service, performance_service

router = APIRouter(prefix="/api/performance", tags=["performance"])

OptionalLLMDep = Annotated[LLMClient | None, Depends(get_optional_llm)]


@router.get("/courses/{course_id}")
def course_performance(course_id: str, user: CurrentUser, db: DbDep, range: PerformanceRange = "30d") -> PerformanceOut:  # noqa: A002
    """API-14: metrics, weak topics, engagement score, assignments aur aakhri recommendations (UC-13).

    403 doosre ka course, 404 ghalat ID, 409 hidden course, 400 ghalat range.
    """
    course = course_service.get_owned_course(db, user["_id"], course_id)
    return performance_service.compute(db, course, range)


@router.post("/courses/{course_id}/recommendations")
def course_recommendations(
    course_id: str,
    body: RecommendationRequest,
    user: CurrentUser,
    db: DbDep,
    settings: SettingsDep,
    llm: OptionalLLMDep,
) -> RecommendationsOut:
    """FR-034: Groq study recommendations (BR-08 label); 409 kam activity, 429, 502 AI fail, 503 key nahi."""
    course = course_service.get_owned_course(db, user["_id"], course_id)
    performance_service.check_visible(course)  # hidden course 409, rate limit ginne se pehle
    check_rate_limit(db, "performance", user["_id"], settings.performance_rate_per_minute)
    return performance_service.recommend(db, llm, course, body.range)
