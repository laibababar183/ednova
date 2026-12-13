"""Tests for the real HTTP Google client using httpx.MockTransport, so no network or real keys (SI-01, SI-02)."""

import json
from urllib.parse import parse_qs

import httpx
import pytest

from app.core.errors import ServiceNotConfigured
from app.integrations.google_client import (
    CLASSROOM_API,
    REVOKE_URL,
    TOKEN_URL,
    GoogleError,
    HttpGoogleClient,
)
from tests.conftest import make_settings

SETTINGS = make_settings(google_client_id="client-id", google_client_secret="client-secret")


def client_with(handler) -> HttpGoogleClient:
    """Diye gaye handler wale MockTransport ke saath asli client banata hai."""
    return HttpGoogleClient(SETTINGS, http=httpx.Client(transport=httpx.MockTransport(handler)))


def form(request: httpx.Request) -> dict[str, str]:
    """POST body (form data) ko dict mein badalta hai."""
    return {k: v[0] for k, v in parse_qs(request.content.decode()).items()}


def test_requires_client_id_and_secret() -> None:
    """Google keys na hon to service not configured."""
    with pytest.raises(ServiceNotConfigured):
        HttpGoogleClient(make_settings())


def test_authorization_url_requests_offline_access() -> None:
    """Consent URL mein offline access ho takay refresh token mile (FR-002)."""
    url = client_with(lambda r: httpx.Response(500)).authorization_url(["openid"], "state-123")
    assert "access_type=offline" in url
    assert "state=state-123" in url
    assert "client_id=client-id" in url


def test_exchange_code_posts_form_and_parses_tokens() -> None:
    """Code exchange sahi form data bheje aur scopes/expiry parse kare."""
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["form"] = form(request)
        body = {"access_token": "at", "refresh_token": "rt", "expires_in": 3599, "scope": "openid email"}
        return httpx.Response(200, json=body)

    tokens = client_with(handler).exchange_code("the-code")
    assert seen["url"] == TOKEN_URL
    assert seen["form"]["grant_type"] == "authorization_code"
    assert seen["form"]["code"] == "the-code"
    assert seen["form"]["client_secret"] == "client-secret"
    assert tokens.access_token == "at"
    assert tokens.refresh_token == "rt"
    assert tokens.scopes == ["openid", "email"]


def test_invalid_grant_is_mapped() -> None:
    """Google 'invalid_grant' de to GoogleError kind invalid_grant ho (reauth ke liye)."""
    client = client_with(lambda r: httpx.Response(400, json={"error": "invalid_grant"}))
    with pytest.raises(GoogleError) as excinfo:
        client.refresh("old-refresh")
    assert excinfo.value.kind == "invalid_grant"


def test_refresh_keeps_refresh_token_when_google_omits_it() -> None:
    """Refresh response mein naya refresh token na ho to purana hi rahe."""
    client = client_with(lambda r: httpx.Response(200, json={"access_token": "new", "expires_in": 3600}))
    assert client.refresh("keep-me").refresh_token == "keep-me"


@pytest.mark.parametrize(
    ("status", "kind"), [(401, "unauthorized"), (403, "forbidden"), (429, "rate_limited"), (500, "provider_error")]
)
def test_http_errors_are_mapped(status: int, kind: str) -> None:
    """HTTP status sahi GoogleError kind mein badle (quota, permission waghera)."""
    client = client_with(lambda r: httpx.Response(status, json={"error": {"message": "secret detail"}}))
    with pytest.raises(GoogleError) as excinfo:
        client.list_courses("at")
    assert excinfo.value.kind == kind
    assert "secret detail" not in str(excinfo.value)


def test_network_error_is_provider_error() -> None:
    """Network fail ho to provider_error."""

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down", request=request)

    with pytest.raises(GoogleError) as excinfo:
        client_with(handler).exchange_code("c")
    assert excinfo.value.kind == "provider_error"


def test_list_courses_follows_pages_with_bearer_token() -> None:
    """FR-003: saare pages aayen, sirf ACTIVE courses maange jayein aur Bearer token header mein ho."""
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if "pageToken" not in request.url.params:
            return httpx.Response(200, json={"courses": [{"id": "1"}], "nextPageToken": "p2"})
        return httpx.Response(200, json={"courses": [{"id": "2"}]})

    courses = client_with(handler).list_courses("access-123")
    assert [c["id"] for c in courses] == ["1", "2"]
    assert all(str(r.url).startswith(f"{CLASSROOM_API}/courses") for r in requests)
    assert all(r.url.params["courseStates"] == "ACTIVE" for r in requests)
    assert all(r.headers["authorization"] == "Bearer access-123" for r in requests)
    assert all("access-123" not in str(r.url) for r in requests)


def test_course_lists_handle_empty_responses() -> None:
    """Materials/assignments/announcements khali hon to khali list."""
    client = client_with(lambda r: httpx.Response(200, json={}))
    assert client.list_course_materials("at", "c1") == []
    assert client.list_coursework("at", "c1") == []
    assert client.list_announcements("at", "c1") == []


def test_revoke_sends_token_in_body_not_url() -> None:
    """UC-14: revoke mein token URL mein na jaye (logs mein na aaye)."""
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["form"] = form(request)
        return httpx.Response(200)

    client_with(handler).revoke("tok-123")
    assert seen["url"] == REVOKE_URL
    assert seen["form"] == {"token": "tok-123"}


def test_fetch_profile_parses_userinfo() -> None:
    """Google profile sahi parse ho."""
    body = {"sub": "s1", "email": "a@example.com", "email_verified": True, "name": "A"}
    profile = client_with(lambda r: httpx.Response(200, content=json.dumps(body))).fetch_profile("at")
    assert (profile.sub, profile.email, profile.email_verified, profile.name) == ("s1", "a@example.com", True, "A")
