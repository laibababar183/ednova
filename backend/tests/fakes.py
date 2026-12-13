"""In-memory fake of the Google client so tests never call Google or need real keys."""

from datetime import timedelta
from urllib.parse import urlencode

from app.core.db import utcnow
from app.integrations.google_client import CLASSROOM_SCOPES, GoogleError, GoogleProfile, GoogleTokens


class FakeGoogleClient:
    """GoogleClient jaisa hi interface; har cheez test se control hoti hai aur calls record hoti hain."""

    def __init__(self) -> None:
        """Default: verified profile, poore Classroom scopes, koi course nahi, koi error nahi."""
        self.profile = GoogleProfile(sub="google-sub-1", email="student1@example.com", email_verified=True, name="Ali")
        self.granted_scopes: list[str] = list(CLASSROOM_SCOPES)
        self.return_refresh_token = True
        self.courses: list[dict] = []
        self.exchange_error: GoogleError | None = None
        self.refresh_error: GoogleError | None = None
        self.revoke_error: GoogleError | None = None
        self.list_error: GoogleError | None = None
        self.revoked: list[str] = []
        self.refresh_calls = 0
        self.access_tokens_seen: list[str] = []
        self._counter = 0

    def _next_token(self, prefix: str) -> str:
        """Har baar naya fake token string banata hai."""
        self._counter += 1
        return f"{prefix}-{self._counter}"

    def authorization_url(self, scopes: list[str], state: str) -> str:
        """Fake consent URL jis mein scopes aur state dikhte hain."""
        return "https://accounts.google.test/auth?" + urlencode({"scope": " ".join(scopes), "state": state})

    def exchange_code(self, code: str) -> GoogleTokens:
        """Fake tokens deta hai, ya set kiya hua error."""
        if self.exchange_error:
            raise self.exchange_error
        return GoogleTokens(
            access_token=self._next_token("fake-access"),
            refresh_token=self._next_token("fake-refresh") if self.return_refresh_token else None,
            expires_at=utcnow() + timedelta(hours=1),
            scopes=list(self.granted_scopes),
        )

    def refresh(self, refresh_token: str) -> GoogleTokens:
        """Refresh call record karta hai aur naya access token deta hai."""
        self.refresh_calls += 1
        if self.refresh_error:
            raise self.refresh_error
        return GoogleTokens(
            access_token=self._next_token("fake-access"),
            refresh_token=None,
            expires_at=utcnow() + timedelta(hours=1),
            scopes=list(self.granted_scopes),
        )

    def revoke(self, token: str) -> None:
        """Revoke ko record karta hai, ya error deta hai."""
        if self.revoke_error:
            raise self.revoke_error
        self.revoked.append(token)

    def fetch_profile(self, access_token: str) -> GoogleProfile:
        """Set ki hui profile deta hai."""
        return self.profile

    def list_courses(self, access_token: str) -> list[dict]:
        """Set kiye hue courses deta hai aur istemal hua token record karta hai."""
        self.access_tokens_seen.append(access_token)
        if self.list_error:
            raise self.list_error
        return list(self.courses)

    def list_course_materials(self, access_token: str, course_id: str) -> list[dict]:
        """Fake: koi material nahi."""
        return []

    def list_coursework(self, access_token: str, course_id: str) -> list[dict]:
        """Fake: koi assignment nahi."""
        return []

    def list_announcements(self, access_token: str, course_id: str) -> list[dict]:
        """Fake: koi announcement nahi."""
        return []
