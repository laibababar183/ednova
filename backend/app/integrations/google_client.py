"""Google OAuth 2.0 + Classroom API v1 + Drive v3 client (SI-01, SI-02, FR-002, FR-003, FR-010).

Talks to Google's REST endpoints with httpx. Tokens are never logged (SEC-01).
Tests replace this with a fake through FastAPI dependency overrides, so no real keys are needed.
"""

import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Protocol
from urllib.parse import urlencode

import httpx
from fastapi import Request

from app.core.config import Settings
from app.core.db import utcnow
from app.core.errors import ServiceNotConfigured

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"
CLASSROOM_API = "https://classroom.googleapis.com/v1"
DRIVE_API = "https://www.googleapis.com/drive/v3"
DRIVE_FILE_FIELDS = "id,name,mimeType,modifiedTime,md5Checksum,size,webViewLink"

LOGIN_SCOPES = ["openid", "email", "profile"]
COURSES_SCOPE = "https://www.googleapis.com/auth/classroom.courses.readonly"
# FR-003: courses, materials, assignments, announcements; Drive for material files (M-03). Read-only only (BR-02).
CLASSROOM_SCOPES = [
    *LOGIN_SCOPES,
    COURSES_SCOPE,
    "https://www.googleapis.com/auth/classroom.courseworkmaterials.readonly",
    "https://www.googleapis.com/auth/classroom.coursework.me.readonly",
    "https://www.googleapis.com/auth/classroom.announcements.readonly",
    "https://www.googleapis.com/auth/drive.readonly",
]

HTTP_TIMEOUT_SECONDS = 15.0
# TBD-01 decision: Classroom/Drive reads retry 3 times on 429/5xx/network errors with exponential backoff
RETRY_DELAYS_SECONDS = (1.0, 2.0, 4.0)


class GoogleError(Exception):
    """Google se aane wala error.

    `kind`: invalid_grant, unauthorized, forbidden, not_found, rate_limited, too_large, provider_error.
    """

    def __init__(self, kind: str, status_code: int | None = None) -> None:
        super().__init__(kind)
        self.kind = kind
        self.status_code = status_code


@dataclass
class GoogleTokens:
    """Google se mile tokens. refresh_token sirf pehli consent par aata hai."""

    access_token: str
    refresh_token: str | None
    expires_at: datetime
    scopes: list[str]


@dataclass
class GoogleProfile:
    """Google account ki basic pehchaan (sub = Google ka permanent user ID)."""

    sub: str
    email: str
    email_verified: bool
    name: str


class GoogleClient(Protocol):
    """Google ke saath saare kaam; asli aur fake dono client yahi methods dete hain."""

    def authorization_url(self, scopes: list[str], state: str) -> str:
        """Google consent screen ka URL."""

    def exchange_code(self, code: str) -> GoogleTokens:
        """Authorization code ko tokens se badalta hai."""

    def refresh(self, refresh_token: str) -> GoogleTokens:
        """Naya access token leta hai."""

    def revoke(self, token: str) -> None:
        """Google par token revoke karta hai."""

    def fetch_profile(self, access_token: str) -> GoogleProfile:
        """Google account ki profile laata hai."""

    def list_courses(self, access_token: str) -> list[dict]:
        """User ke active Classroom courses."""

    def list_course_materials(self, access_token: str, course_id: str) -> list[dict]:
        """Course ke materials."""

    def list_coursework(self, access_token: str, course_id: str) -> list[dict]:
        """Course ke assignments."""

    def list_announcements(self, access_token: str, course_id: str) -> list[dict]:
        """Course ke announcements."""

    def list_my_submissions(self, access_token: str, course_id: str) -> list[dict]:
        """Course ke saare assignments par signed-in student ki apni submissions (FR-032)."""

    def get_drive_file(self, access_token: str, file_id: str) -> dict:
        """Drive file ka metadata (mimeType, modifiedTime, md5Checksum, size)."""

    def download_drive_file(self, access_token: str, file_id: str, max_bytes: int) -> bytes:
        """Drive file ka content; max_bytes se bara ho to GoogleError('too_large')."""

    def export_drive_file(self, access_token: str, file_id: str, mime_type: str, max_bytes: int) -> bytes:
        """Google Docs/Slides ko diye gaye format (jaise text/plain) mein export karta hai."""


def _error_from_response(response: httpx.Response) -> GoogleError:
    """HTTP status ko GoogleError kind mein badalta hai. Response body log/return nahi hota (SEC-01)."""
    status = response.status_code
    if status == 400 and _json_error(response) == "invalid_grant":
        return GoogleError("invalid_grant", status)
    kind = {401: "unauthorized", 403: "forbidden", 404: "not_found", 429: "rate_limited"}.get(status, "provider_error")
    return GoogleError(kind, status)


def _json_error(response: httpx.Response) -> str | None:
    """OAuth error body se 'error' field nikalta hai, agar ho."""
    try:
        body = response.json()
    except ValueError:
        return None
    return body.get("error") if isinstance(body, dict) else None


def _tokens_from_body(body: dict, fallback_scopes: list[str] | None = None) -> GoogleTokens:
    """Google token response ko GoogleTokens mein badalta hai."""
    scope_text = body.get("scope")
    return GoogleTokens(
        access_token=body["access_token"],
        refresh_token=body.get("refresh_token"),
        expires_at=utcnow() + timedelta(seconds=int(body.get("expires_in", 3600))),
        scopes=scope_text.split() if scope_text else list(fallback_scopes or []),
    )


class HttpGoogleClient:
    """Asli Google client jo httpx se Google ke REST endpoints call karta hai."""

    def __init__(
        self,
        settings: Settings,
        http: httpx.Client | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        """Google client ID/secret zaroori hain; na hon to 503 (service not configured).

        `sleep` sirf tests ke liye badla jata hai takay retry ka intezar na karna pare.
        """
        if not (settings.google_client_id and settings.google_client_secret):
            raise ServiceNotConfigured("google")
        self._client_id = settings.google_client_id
        self._client_secret = settings.google_client_secret
        self._redirect_uri = settings.google_redirect_uri
        self._http = http or httpx.Client(timeout=HTTP_TIMEOUT_SECONDS)
        self._sleep = sleep

    def authorization_url(self, scopes: list[str], state: str) -> str:
        """Consent screen URL banata hai; offline access se refresh token milta hai (FR-002)."""
        params = {
            "client_id": self._client_id,
            "redirect_uri": self._redirect_uri,
            "response_type": "code",
            "scope": " ".join(scopes),
            "state": state,
            "access_type": "offline",
            "include_granted_scopes": "true",
            "prompt": "consent",
        }
        return f"{AUTH_URL}?{urlencode(params)}"

    def _post_token(self, data: dict) -> dict:
        """Token endpoint par POST karta hai; network ya Google error par GoogleError."""
        try:
            response = self._http.post(TOKEN_URL, data=data)
        except httpx.HTTPError as exc:
            raise GoogleError("provider_error") from exc
        if response.status_code != 200:
            raise _error_from_response(response)
        return response.json()

    def exchange_code(self, code: str) -> GoogleTokens:
        """Authorization code ke badle access/refresh token leta hai (UC-03 step 4)."""
        body = self._post_token(
            {
                "code": code,
                "client_id": self._client_id,
                "client_secret": self._client_secret,
                "redirect_uri": self._redirect_uri,
                "grant_type": "authorization_code",
            }
        )
        return _tokens_from_body(body)

    def refresh(self, refresh_token: str) -> GoogleTokens:
        """Refresh token se naya access token leta hai (FR-002 token refresh)."""
        body = self._post_token(
            {
                "refresh_token": refresh_token,
                "client_id": self._client_id,
                "client_secret": self._client_secret,
                "grant_type": "refresh_token",
            }
        )
        tokens = _tokens_from_body(body)
        tokens.refresh_token = tokens.refresh_token or refresh_token
        return tokens

    def revoke(self, token: str) -> None:
        """Google par token revoke karta hai (UC-14). Token body mein jata hai, URL mein nahi."""
        try:
            response = self._http.post(REVOKE_URL, data={"token": token})
        except httpx.HTTPError as exc:
            raise GoogleError("provider_error") from exc
        if response.status_code != 200:
            raise _error_from_response(response)

    def _with_retry(self, call: Callable[[], object]) -> object:
        """Call chalata hai; 429/5xx/network error par backoff ke saath dobara (TBD-01, Section 4.6 risk table)."""
        for delay in (*RETRY_DELAYS_SECONDS, None):
            try:
                return call()
            except GoogleError as exc:
                server_error = exc.kind == "provider_error" and (exc.status_code or 500) >= 500
                if not (exc.kind == "rate_limited" or server_error) or delay is None:
                    raise
            self._sleep(delay)
        raise GoogleError("provider_error")  # loop hamesha return/raise karta hai; ye line sirf type checker ke liye

    def _get(self, url: str, access_token: str, params: dict | None = None) -> dict:
        """Bearer token ke saath GET (retry ke saath); error par GoogleError."""

        def call() -> dict:
            try:
                response = self._http.get(url, params=params, headers={"Authorization": f"Bearer {access_token}"})
            except httpx.HTTPError as exc:
                raise GoogleError("provider_error") from exc
            if response.status_code != 200:
                raise _error_from_response(response)
            return response.json()

        return self._with_retry(call)  # type: ignore[return-value]

    def _get_bytes(self, url: str, access_token: str, max_bytes: int, params: dict | None = None) -> bytes:
        """File content stream karta hai; max_bytes se zyada ho to foran ruk kar GoogleError('too_large')."""

        def call() -> bytes:
            headers = {"Authorization": f"Bearer {access_token}"}
            try:
                with self._http.stream("GET", url, params=params, headers=headers) as response:
                    if response.status_code != 200:
                        response.read()
                        raise _error_from_response(response)
                    data = bytearray()
                    for chunk in response.iter_bytes():
                        data.extend(chunk)
                        if len(data) > max_bytes:
                            raise GoogleError("too_large")
                    return bytes(data)
            except httpx.HTTPError as exc:
                raise GoogleError("provider_error") from exc

        return self._with_retry(call)  # type: ignore[return-value]

    def fetch_profile(self, access_token: str) -> GoogleProfile:
        """Google account ki ID, email aur naam laata hai."""
        body = self._get(USERINFO_URL, access_token)
        return GoogleProfile(
            sub=body["sub"],
            email=body.get("email", ""),
            email_verified=bool(body.get("email_verified")),
            name=body.get("name") or body.get("email", ""),
        )

    def _list_all(self, path: str, key: str, access_token: str, params: dict | None = None) -> list[dict]:
        """Classroom ki paginated list ke saare pages jama karta hai."""
        items: list[dict] = []
        page_params = {"pageSize": 100, **(params or {})}
        while True:
            body = self._get(f"{CLASSROOM_API}/{path}", access_token, page_params)
            items.extend(body.get(key, []))
            next_token = body.get("nextPageToken")
            if not next_token:
                return items
            page_params = {**page_params, "pageToken": next_token}

    def list_courses(self, access_token: str) -> list[dict]:
        """Sirf wo active courses jin mein user enrolled hai (FR-003, BR-02)."""
        return self._list_all("courses", "courses", access_token, {"courseStates": "ACTIVE"})

    def list_course_materials(self, access_token: str, course_id: str) -> list[dict]:
        """Course ke materials (M-03 indexing ke liye)."""
        return self._list_all(f"courses/{course_id}/courseWorkMaterials", "courseWorkMaterial", access_token)

    def list_coursework(self, access_token: str, course_id: str) -> list[dict]:
        """Course ke assignments (M-03 aur M-08 ke liye)."""
        return self._list_all(f"courses/{course_id}/courseWork", "courseWork", access_token)

    def list_announcements(self, access_token: str, course_id: str) -> list[dict]:
        """Course ke announcements (M-03 indexing ke liye)."""
        return self._list_all(f"courses/{course_id}/announcements", "announcements", access_token)

    def list_my_submissions(self, access_token: str, course_id: str) -> list[dict]:
        """FR-032: student ki apni submissions (state, late, assignedGrade); scope coursework.me.readonly (BR-02).

        `courseWorkId=-` saare assignments ek saath deta hai; `userId=me` sirf isi user ka data.
        """
        return self._list_all(
            f"courses/{course_id}/courseWork/-/studentSubmissions", "studentSubmissions", access_token, {"userId": "me"}
        )

    def get_drive_file(self, access_token: str, file_id: str) -> dict:
        """FR-011: file ka version (modifiedTime/md5Checksum) bina download kiye maloom karta hai."""
        params = {"fields": DRIVE_FILE_FIELDS, "supportsAllDrives": "true"}
        return self._get(f"{DRIVE_API}/files/{file_id}", access_token, params)

    def download_drive_file(self, access_token: str, file_id: str, max_bytes: int) -> bytes:
        """FR-010: PDF/text jaisi asli files ka content (size limit ke saath)."""
        params = {"alt": "media", "supportsAllDrives": "true"}
        return self._get_bytes(f"{DRIVE_API}/files/{file_id}", access_token, max_bytes, params)

    def export_drive_file(self, access_token: str, file_id: str, mime_type: str, max_bytes: int) -> bytes:
        """FR-010: Google Docs/Slides ko text/plain mein export karta hai."""
        return self._get_bytes(f"{DRIVE_API}/files/{file_id}/export", access_token, max_bytes, {"mimeType": mime_type})


def get_google_client(request: Request) -> GoogleClient:
    """FastAPI dependency: asli Google client. Tests isay fake client se override karte hain."""
    return HttpGoogleClient(request.app.state.settings)


def get_optional_google_client(request: Request) -> GoogleClient | None:
    """Google keys set na hon to None; deletion jaise kaam Google ke baghair bhi chalne chahiyein (FR-004)."""
    try:
        return HttpGoogleClient(request.app.state.settings)
    except ServiceNotConfigured:
        return None
