"""Account data endpoint: disconnect Google, delete data, delete account (API-16, FR-004, BR-03)."""

from typing import Annotated

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse

from app.core.deps import CurrentUser, DbDep, SettingsDep
from app.integrations.google_client import GoogleClient, get_optional_google_client
from app.integrations.vector_store import VectorStore, get_optional_vector_store
from app.models.account import AccountDataRequest, AccountDataResult
from app.services import account_deletion

router = APIRouter(prefix="/api/account", tags=["account"])

OptionalGoogleDep = Annotated[GoogleClient | None, Depends(get_optional_google_client)]
OptionalVectorStoreDep = Annotated[VectorStore | None, Depends(get_optional_vector_store)]


@router.delete("/data", response_model=AccountDataResult)
def account_data(
    data: AccountDataRequest,
    user: CurrentUser,
    db: DbDep,
    settings: SettingsDep,
    client: OptionalGoogleDep,
    vector_store: OptionalVectorStoreDep,
) -> JSONResponse:
    """API-16: confirm ke baad action chalata hai; sab kamyab ho to 200, kuch fail ho to 207.

    Pinecone configured ho to course vectors bhi mitte hain (FR-004, M-03 knowledge_base step).
    """
    result = account_deletion.perform_account_action(db, settings, client, user, data, vector_store)
    status_code = 207 if result.status == "partial" else 200
    return JSONResponse(result.model_dump(), status_code=status_code)
