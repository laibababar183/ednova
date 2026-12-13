"""User request/response schemas (FR-001, UC-01, UC-02, SRS 4.4 User entity)."""

from datetime import datetime

from pydantic import BaseModel, EmailStr, Field, field_validator

# bcrypt sirf pehle 72 bytes parhta hai, is liye isse lamba password allow nahi
MAX_PASSWORD_BYTES = 72

# FR-025: naye user ki default settings
DEFAULT_PREFERENCES: dict = {"email_notifications": True}


class RegisterRequest(BaseModel):
    """Email/password se naya account banane ka input (UC-01)."""

    name: str = Field(min_length=1, max_length=100)
    email: EmailStr
    password: str = Field(min_length=8)

    @field_validator("name")
    @classmethod
    def name_not_blank(cls, value: str) -> str:
        """Naam ke aage peeche ki khali jagah hatata hai; sirf spaces wala naam reject."""
        value = value.strip()
        if not value:
            raise ValueError("Name is required")
        return value

    @field_validator("password")
    @classmethod
    def password_fits_bcrypt(cls, value: str) -> str:
        """Password 72 bytes se lamba na ho (bcrypt limit)."""
        if len(value.encode("utf-8")) > MAX_PASSWORD_BYTES:
            raise ValueError(f"Password must be at most {MAX_PASSWORD_BYTES} bytes")
        return value


class LoginRequest(BaseModel):
    """Email/password se sign in ka input (UC-02)."""

    email: EmailStr
    password: str = Field(min_length=1, max_length=200)


class UserOut(BaseModel):
    """User ki safe public info; password hash ya Google tokens kabhi nahi (NFR-04)."""

    id: str
    name: str
    email: str
    auth_provider: str
    created_at: datetime


class AuthResponse(BaseModel):
    """Login/register ke baad milne wala session token aur user summary (API-01, API-02)."""

    access_token: str
    token_type: str = "bearer"
    expires_in: int
    user: UserOut


def normalize_email(email: str) -> str:
    """Email ko lowercase karta hai takay Student@X aur student@x ek hi account hon."""
    return email.strip().lower()


def user_out(user: dict) -> UserOut:
    """MongoDB user document ko safe UserOut mein badalta hai."""
    return UserOut(
        id=str(user["_id"]),
        name=user.get("name", ""),
        email=user["email"],
        auth_provider=user.get("auth_provider", "password"),
        created_at=user["created_at"],
    )
