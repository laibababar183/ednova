"""Health endpoint used for deployment checks (SRS 5.5) and uptime monitoring (NFR-07)."""

from fastapi import APIRouter, Request

from app.core.config import Settings

router = APIRouter(tags=["health"])


@router.get("/health")
def health(request: Request) -> dict:
    """Server zinda hai ya nahi batata hai.

    Non-production mein ye bhi batata hai ke kaun si keys set hain; values kabhi nahi (NFR-04).
    """
    settings: Settings = request.app.state.settings
    body: dict = {"status": "ok", "env": settings.app_env}
    if not settings.is_production:
        body["services"] = settings.configured_services()
    return body
