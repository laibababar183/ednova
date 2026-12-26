"""Tests for the real HTTP Google client using httpx.MockTransport, so no network or real keys (SI-01, SI-02)."""

import json
from urllib.parse import parse_qs

import httpx
import pytest

from app.core.errors import ServiceNotConfigured
from app.integrations.google_client import (
    CLASSROOM_API,
    DRIVE_API,
    REVOKE_URL,
    TOKEN_URL,
    GoogleError,
    HttpGoogleClient,
)
from tests.conftest import make_settings

SETTINGS = make_settings(google_client_id="client-id", google_client_secret="client-secret")


def client_with(handler, sleeps: list[float] | None = None) -> HttpGoogleClient:
    """Diye gaye handler wale MockTransport ke saath asli client; retry ka intezar `sleeps` mein record hota hai."""
    record = sleeps if sleeps is not None else []
    return HttpGoogleClient(SETTINGS, http=httpx.Client(transport=httpx.MockTransport(handler)), sleep=record.append)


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


def test_list_my_submissions_asks_only_for_this_student() -> None:
    """FR-032: saare assignments (`-`) par sirf `userId=me` ki submissions, saare pages ke saath."""
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if "pageToken" not in request.url.params:
            return httpx.Response(200, json={"studentSubmissions": [{"id": "s1"}], "nextPageToken": "p2"})
        return httpx.Response(200, json={"studentSubmissions": [{"id": "s2"}]})

    items = client_with(handler).list_my_submissions("access-1", "c1")
    assert [s["id"] for s in items] == ["s1", "s2"]
    assert all(r.url.path == "/v1/courses/c1/courseWork/-/studentSubmissions" for r in requests)
    assert all(r.url.params["userId"] == "me" for r in requests)
    assert client_with(lambda r: httpx.Response(200, json={})).list_my_submissions("at", "c1") == []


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


# ---- M-03: Drive content + retry/backoff (FR-010, FR-011, TBD-01) ----


def test_drive_metadata_asks_only_for_version_fields() -> None:
    """FR-011: version check ke liye sirf metadata fields maange jate hain, file download nahi hoti."""
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"id": "f1", "mimeType": "application/pdf", "modifiedTime": "t1"})

    meta = client_with(handler).get_drive_file("access-1", "f1")
    assert meta["modifiedTime"] == "t1"
    assert str(seen[0].url).startswith(f"{DRIVE_API}/files/f1?")
    assert "modifiedTime" in seen[0].url.params["fields"]
    assert "alt" not in seen[0].url.params
    assert seen[0].headers["Authorization"] == "Bearer access-1"


def test_download_and_export_return_bytes() -> None:
    """PDF download (alt=media) aur Google Docs ka text/plain export."""

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/export"):
            assert request.url.params["mimeType"] == "text/plain"
            return httpx.Response(200, content=b"doc text")
        assert request.url.params["alt"] == "media"
        return httpx.Response(200, content=b"%PDF-bytes")

    client = client_with(handler)
    assert client.download_drive_file("a", "f1", max_bytes=100) == b"%PDF-bytes"
    assert client.export_drive_file("a", "d1", "text/plain", max_bytes=100) == b"doc text"


def test_download_stops_when_file_is_too_large() -> None:
    """TBD-02: 20 MB se bari file poori download nahi hoti; too_large error, retry bhi nahi."""
    sleeps: list[float] = []
    client = client_with(lambda r: httpx.Response(200, content=b"x" * 50), sleeps)
    with pytest.raises(GoogleError) as info:
        client.download_drive_file("a", "big", max_bytes=10)
    assert info.value.kind == "too_large"
    assert sleeps == []


def test_missing_drive_file_is_not_found() -> None:
    """404 alag kind deta hai (file delete ho chuki) aur retry nahi hota."""
    sleeps: list[float] = []
    with pytest.raises(GoogleError) as info:
        client_with(lambda r: httpx.Response(404), sleeps).get_drive_file("a", "gone")
    assert info.value.kind == "not_found"
    assert sleeps == []


def test_rate_limit_and_server_errors_retry_with_backoff() -> None:
    """TBD-01: 429/5xx par 1s, 2s, 4s ke waqfe se retry; phir kamyabi."""
    responses = iter([httpx.Response(429), httpx.Response(503), httpx.Response(200, json={"announcements": []})])
    sleeps: list[float] = []
    client = client_with(lambda r: next(responses), sleeps)
    assert client.list_announcements("a", "c1") == []
    assert sleeps == [1.0, 2.0]


def test_retries_give_up_after_three_attempts() -> None:
    """Teen retries ke baad bhi 5xx ho to error (sync is item/course ko failed mark karegi)."""
    sleeps: list[float] = []
    with pytest.raises(GoogleError) as info:
        client_with(lambda r: httpx.Response(500), sleeps).list_course_materials("a", "c1")
    assert info.value.kind == "provider_error"
    assert sleeps == [1.0, 2.0, 4.0]


def test_permission_errors_are_not_retried() -> None:
    """403 jaisi pakki ghalti par dobara koshish bekaar hai."""
    sleeps: list[float] = []
    with pytest.raises(GoogleError) as info:
        client_with(lambda r: httpx.Response(403), sleeps).list_coursework("a", "c1")
    assert info.value.kind == "forbidden"
    assert sleeps == []
