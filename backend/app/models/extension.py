"""Website -> extension sign-in handoff schemas (FR-027, UC-02 1a, CON-03, BR-01, TBD-09)."""

from pydantic import BaseModel, Field


class ExtensionCodeOut(BaseModel):
    """Signed-in website user ke liye ek-baar wala code jo website extension ko deti hai."""

    code: str
    expires_in: int


class ExtensionTokenRequest(BaseModel):
    """Extension yahi code bhej kar apna EDNOVA session leta hai."""

    code: str = Field(min_length=1, max_length=200)
