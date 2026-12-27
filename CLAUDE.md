# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project
EDNOVA is an FYP (Air University). It is an AI academic companion for Google Classroom, made of a website and a Chrome extension. The spec is `EDNOVA_SRS_SDS.pdf` (v1.1) and it is the source of truth. Use `/srs` to look up the exact FR/BR/NFR/API/UC text before implementing or changing a feature. 
The project is being built from scratch. The "implemented UI" screenshots in SRS Section 5.4 are dummy mockups; there is no existing code to find.

## This branch (`project`)
This branch is `main` without the meetings module (M-04, FR-013 to FR-017), removed at the user's request on 2026-12-28. `main` keeps the full project.
- There is no meeting code here: no `/api/meetings` or `/ws/meetings`, no `/meetings/{link}` page, no `MEETING_*` / `STUN_*` / `TURN_*` settings. The M-04 notes below (TBD-04, the M-04 checklist, the meeting room design and the build order) describe `main` only.
- Don't add meeting code to this branch, and don't merge this branch into `main`: that would delete the meetings module there.
- M-05 (notetaker), FR-028 and FR-029 depend on meetings, so they can't be built here.
- Shared website helpers moved out of the meeting folder: `web/components/Icon.jsx` and `web/lib/initial.js`.

## Communication
- Talk to the user in Roman Urdu. Identifiers and commit messages stay in English.

## Coding rules
- Every function or method gets a comment or docstring saying what it does. The text may be in Roman Urdu or English.
- Reference the SRS IDs that code implements in its comments, e.g. `# FR-006, BR-04: retrieval sirf selected course namespace se`. Use FR/BR/NFR/API/SEC/UC IDs, looked up with `/srs`.
- Deliver complete, ready-to-run code: no placeholders, no `TODO: implement`, no `...` stubs. Include the imports, the dependency entries (`requirements.txt` / `package.json`), the new variables in `.env.example`, and the commands to run it.
- Every module ships with its tests in the same change: pytest for `backend/`, and the JS test runner for `web/` and `extension/`. Cover the relevant acceptance criteria and the Chapter 6 test cases (UT-xx). Run the tests before saying the work is done.

## Layout and commands
- `backend/`: Python 3.11+ (the local machine has 3.12) + FastAPI.
  - Uses venv + pip: runtime deps go in `requirements.txt`, dev deps in `requirements-dev.txt`, both pinned with `==`. No Poetry/uv.
  - Data lives in MongoDB 8.0 and Pinecone; AI uses LangChain + Groq, and transcription uses Whisper.
  - Layout: `app/{core,api/routes,models,services,ai,workers}`. `app.main:create_app(settings)` is the app factory.
  - Run every command from `backend/` (the venv is `backend/venv`):
    - Setup: `python -m venv venv && venv/Scripts/python -m pip install -r requirements-dev.txt`
    - Run: `venv/Scripts/python -m uvicorn app.main:app --reload`
    - Test: `venv/Scripts/python -m pytest`
    - Lint/format: `venv/Scripts/ruff check . --exclude venv` and `venv/Scripts/ruff format . --exclude venv`
  - Tests build their settings with `make_settings(...)` from `tests/conftest.py` (`_env_file=None`), so they never read the real `.env`.
- `web/`: Next.js 14 (App Router, JavaScript, `.jsx` for components), React 18, npm. The `@/` alias points to `web/`.
  - Commands: `npm run dev | build | lint | format | test`. Tests run on Vitest + jsdom + Testing Library.
- `extension/`: React 18 + Vite, Chrome Manifest V3, npm. Chromium only.
  - There is no static manifest file: `src/manifest.js` (`buildManifest`) builds the manifest from `VITE_API_URL` / `VITE_WEB_URL`, and a Vite plugin writes it to `dist/manifest.json`.
  - The build has two entries: the popup (`index.html`) and the background service worker (`background.js`).
  - Extension tests use `installFakeChrome()` from `src/test-utils/fakeChrome.js`.
  - Commands: `npm run dev | build | lint | format | test`.
  - `npm run build` creates `dist/`. Load that folder in `chrome://extensions` with "Load unpacked".
- Stay on these major versions: Next 14, React 18 and ESLint 8 (legacy `.eslintrc` config). Don't upgrade to newer majors without asking.
- Env files:
  - Each app has its own example file: `backend/.env.example`, `web/.env.example` and `extension/.env.example`. The real files are `backend/.env`, `web/.env.local` and `extension/.env`, and all of them are gitignored.
  - Keep each `.env.example` updated with variable names only, never real values. When you add a new setting, also add it to `Settings` in `app/core/config.py` and to `configured_services()` if it is a service key.
  - `NEXT_PUBLIC_*` and `VITE_*` values get bundled into the client, so they must never hold secrets.

## Architecture rules (never violate)
- Google OAuth happens only on the website/backend. Google tokens are stored encrypted server-side and never reach the extension, the client or the logs (BR-01, SEC-01).
- The extension calls only the FastAPI REST API. It has no direct MongoDB or Pinecone access, does no embeddings and computes no analytics (CON-04).
- Every endpoint checks user/course/meeting ownership. Cross-user access must be denied (NFR-05).
- RAG retrieval is limited to the selected course's Pinecone namespace. If no chunk passes the threshold, return an "insufficient course content" response without calling the LLM (BR-04, Algorithm 1).
- Sync is polling-based and incremental (version_hash diff). Update `last_synced_at` only when the whole sync succeeds; on failure keep the old value (BR-05).
- Host-only meeting actions are checked server-side (BR-06). The AI notetaker must be visibly indicated (BR-07).
- Label AI-generated quizzes, notes and summaries as supplementary study aids (BR-08). Never infer missing grades or submissions (BR-09).
- User-facing errors are generic, with no stack traces or provider secrets. Detailed logs carry a correlation ID (NFR-11).

## Backend patterns (follow in new modules)
- **Errors:** raise `AppError(status, code, message)` from `app/core/errors.py`. Raise `ServiceNotConfigured("x")` when a key is missing; it returns 503 and the app doesn't crash. Validation errors return 400, and their response never echoes the user's input.
- **Dependencies:** use the `Annotated` aliases from `app/core/deps.py`: `CurrentUser`, `DbDep`, `SettingsDep`. Never use `= Depends(...)` defaults, because ruff B008 flags them.
- **Course access:** any course-scoped endpoint must call `course_service.get_owned_course(db, user["_id"], course_id)` (NFR-05, BR-02).
- **Google access:** get Google access tokens only through `google_tokens.get_valid_access_token(...)`, which refreshes the token and marks it reauth when needed. Google tokens are stored encrypted (`TokenCipher`) and never appear in a response.
- **Google client:** call Google only through `app/integrations/google_client.py` (httpx REST; no Google SDKs). Inject it as a dependency with `get_google_client` or `get_optional_google_client`.
- **Deletion:** any module that stores per-user data must call `account_deletion.register_data_step(DeletionStep(name, fn))` so that deleting data or an account also removes it (FR-004). `fn` receives a `DeletionContext` (db, user_id, vector_store). Failed steps go to `deletion_jobs`, and the scheduler retries them.
- **Knowledge base (M-03):**
  - Vectors live only in `course_namespace(course_id)`, one namespace per user-course record, with `course_id`/`source_id`/`version`/`text` metadata. Use the `VectorStore` interface (`app/integrations/vector_store.py`); never call Pinecone directly.
  - Sync status vocabulary is `pending | syncing | success | failed`, mapped to the Figure 4.6 states in `app/models/sync.py`. Only `sync_service._finish_course` may set `last_synced_at`, and only on full success (BR-05).
- **LLM and study tools (M-01):**
  - Call the LLM only through the `LLMClient` interface (`app/integrations/llm.py`, `GroqLLM`); inject it with `get_llm` / `get_optional_llm`. `LLMError(kind)` maps to 502 `ai_unavailable`; a missing key returns 503. Logs carry the error class and retrieval IDs, never prompt text (SEC-03).
  - Prompts treat course excerpts as data, not instructions (SEC-03). `clean_output` strips `<think>` blocks and turns gpt-oss `【n†...】` citations into `[n]`.
  - No answer LLM call happens unless a chunk passes the threshold (BR-04). The only LLM call allowed before that is chat's search-only query rewrite (see Decided). Study tools have no rewrite. AI quizzes, notes and summaries carry `AI_LABEL` (BR-08). The quiz answer key stays server-side until an attempt is submitted; short answers are self-checked by the student (`/api/quiz-attempts/{id}/self-check`).
  - Rate limits use `check_rate_limit(db, bucket, user_id, per_minute)` (`app/core/rate_limit.py`) and return 429.
- **Backend tests:**
  - LLM tests use `FakeLLM` (`replies`, `json_replies`, `error`) and the `fake_llm` fixture; `FakeVectorStore.add_chunks(...)` seeds searchable chunks.
  - Tests use mongomock (`make_db()`), `FakeGoogleClient` (with Classroom content and Drive files) and `FakeVectorStore` (`tests/fakes.py`), injected via `app.dependency_overrides`. Use the `app_client`, `fake_google`, `fake_store` and `signup()` helpers from `tests/conftest.py`. Build PDFs with `make_pdf()`. No real keys or network.
  - Test settings default to `sync_enabled=False`, so the scheduler never starts in tests.
  - Use `example.com` emails in tests: `email-validator` rejects the `.test` domain.
- **Web components:** keep logic in `web/components/*`; pages are thin wrappers that pass navigation callbacks. Call the API only via `lib/api.js` (`apiRequest`, `ApiError`). The session JWT lives in localStorage (`lib/auth.js`). Web tests mock `fetch` with `test-utils/fetchMock.js`.

## Design system (web and extension)
- Direction chosen by the user (2026-12-27): the look of the SRS Section 5.4 screenshots (light lavender background, deep navy, white cards), as a reference and not an exact copy; look only, no function added or removed. The dark theme stays navy + teal. No Figma yet (SRS 3.6 says final colors/fonts follow an approved Figma; if one arrives, change only the tokens). Material Design 3 inspired (SRS 4.5).
- Single source: `design/tokens.css` (colors light/dark, font, type scale, spacing, radius, shadows, focus, motion) and `design/ui.css` (shared components: buttons, inputs, cards, notices, chips, `.sync` status, `.loading`, tabs, chat bubbles, sources, `.ai-label`, course tiles, `.avatar`). The class vocabulary is listed at the top of `ui.css`.
- Edit only `design/`, then run `npm run tokens` in `web/` and `extension/` to copy them to `web/app/design/` and `extension/src/design/` (prettier ignores the copies). The design test in each app (`lib/design.test.js`, `src/design.test.js`) fails if a copy drifts or a main color pair drops below WCAG AA (4.5:1 text, 3:1 borders/focus).
- Every new screen in every module uses these tokens and classes: no raw hex colors, no new font, no remote fonts. App CSS (`web/app/globals.css`, `extension/src/popup.css`) holds layout only.
- Font: bundled, Plus Jakarta Sans via `@fontsource-variable/plus-jakarta-sans` (imported in `web/app/layout.jsx` and `extension/src/main.jsx`), falling back to the system stack. Never load Google Fonts or other remote assets.
- Theme (decided with the user): **light by default in both apps** (SRS 5.4 / Figure 4.17 look, 2026-12-27). Both apps use the same tokens; only `data-theme` differs. Website: `web/lib/theme.js` (`ednova_theme` in localStorage, this browser only; a `<head>` script in `app/layout.jsx` applies it before paint) and a Theme option in Settings: Light (default) / Dark / Same as my device. Extension: the FR-030 preference, default `light`. No `data-theme` = the system setting.
- The meeting room follows the same website theme (user decision, 2026-12-27): light by default, dark when chosen in Settings (or the device setting). There is no separate always-dark meeting theme any more. Live check passed on 2026-12-27 (confirmed by the user): the meeting room worked in the running app with the light theme.
- Website app shell (`web/components/AppShell.jsx`, used by `app/(site)/layout.jsx`). Every new signed-in page renders inside it; never build its own header or nav.
  - Top bar: white (surface color). It holds the hamburger, the EDNOVA "E" logo and name (never a Google logo or Google branding) and the avatar (the user's initial, `.avatar`). The avatar menu has the name, email, Settings and Sign out.
  - Left sidebar on `/dashboard`, `/courses/*`, `/performance` and `/settings` only (`isAppPath`): Home, "Enrolled" with the user's courses (initial in a teal circle, name, section), Performance (M-08), Settings and Sign out. Add an item only when its page exists; never a placeholder (no Meetings/Notes until those modules ship).
  - On desktop the hamburger shrinks the sidebar to icons (remembered in localStorage). Below 768px it is an overlay drawer with a scrim: Escape or the scrim closes it, and focus moves in and back to the hamburger.
  - There is a "Skip to content" link, and focus rings stay visible.
  - The shell only reads existing APIs (`GET /api/auth/me`, `GET /api/courses`). Pages keep their own data and logic.
  - Sign-in, register, home and extension connect pages get the top bar only.
- Course tiles (`ui.css`: `.course-grid` / `.course-tile`, like the extension course cards):
  - The course initial in a soft colored square and the `.sync` badge on top, the name as a link stretched over the whole tile, the section, "Last updated" and "N materials indexed".
  - Footer actions ("Sync now", the Classroom link) sit above the link, so they never open the course.
  - On hover the tile lifts and its border turns the primary color (no motion with reduced motion), and there is a focus ring.
  - Course pages start with a `.course-banner` card (name, section, actions), then `.tabs`.
  - New list-of-things screens (M-05 notes, M-08 analytics) reuse these tile and banner patterns.

## Decided vs TBD
Decided:
- Session: EDNOVA JWT (60 min) in localStorage (web) and chrome.storage.local (extension) (TBD-09). Google sign-in is part of M-02.
- Extension sign-in (M-07), decided with the user: the extension has no login form.
  - The popup opens the website page `/extension/connect`.
  - The signed-in website calls `POST /api/auth/extension-code`, which creates a one-time code (2 min; stored as a hash in `extension_login_codes`, separate from the Google `oauth_login_codes`).
  - The website sends the code to the extension with `chrome.runtime.sendMessage(NEXT_PUBLIC_EXTENSION_ID, ...)`. Only the website origin is allowed, both by `externally_connectable` and by a second check in the background worker.
  - The background worker exchanges the code at `POST /api/auth/extension-token` for its own JWT.
  - After login, the website returns to that page through `lib/returnTo.js` (allowlisted paths only).
  - The extension does not need CORS: `host_permissions` covers the API.
- Extension preferences (FR-030), decided with the user: stored only in `chrome.storage.local` (`ednova_prefs`, `src/preferences.js`). Theme and notification preference survive sign out; the default course is stored with its `userId` and applies only to that user. The notification preference is saved now, but the `notifications` permission is requested only in M-05 (meeting notes ready).
- Embeddings: Pinecone Inference `llama-text-embed-v2` (1024 dims). The same Pinecone key covers it; there is no separate embedding provider.
- TBD-01 polling and retry:
  - Each course syncs every 30 min; a scheduler tick runs every 5 min.
  - Google calls retry 3 times with backoff on 429/5xx.
  - A failed item is retried next cycle. After 5 failures, it is retried at most once every 6 h.
- TBD-02 file types:
  - Indexed: item title/description, Google Docs, Google Slides, PDF, Word .docx, PowerPoint .pptx and .txt/.md. DOCX/PPTX were added later with user approval (python-docx, python-pptx).
  - Recorded as unsupported, not failed: everything else, including images, video, links, Forms, Sheets, old .doc/.ppt, files over 20 MB and scanned PDFs (there is no OCR).
  - When a new type becomes supported, `sync_service._should_process` re-processes only documents stored as unsupported with that MIME type as their reason. Unchanged sources are not touched.
- TBD-03 RAG:
  - Chunks are 1000 characters with 150 overlap. Top-k is 6.
  - The relevance threshold is `RAG_MIN_SCORE=0.33`, the Pinecone cosine score of the best chunk. It was calibrated on the real indexed courses with 62 questions in English and Roman Urdu:
    - in-course questions scored at least 0.373;
    - off-topic and wrong-course questions scored at most 0.298;
    - one in-course question written fully in Urdu words scored 0.275 and is missed.
  - The insufficient-content reply therefore suggests using the course's English keywords.
- M-01 follow-ups: the first search uses the previous user question plus the new one. The last `CHAT_HISTORY_TURNS` messages go into the answer prompt.
- Algorithm 1 addition: chat query rewrite. The user approved it; it is not in the SRS. It handles Roman Urdu and mixed questions such as "Mpi kia hota" (first score 0.239).
  1. Search with the original question. If a chunk scores at least 0.33, answer with no extra LLM call.
  2. Otherwise one short LLM call (`rag.rewrite_prompt`) turns the question into an English search query. The question goes in delimiters as data (SEC-03). The prompt deliberately leaves out the course name, because with it the model added course topics to the query and 7 of 28 wrong questions passed. The rewrite counts in the chat rate limit.
  3. Search the same namespace once with that query. Still below 0.33, or the rewrite fails, times out or comes back empty: return the insufficient reply with no answer call. The query is never shown or saved.
  4. The answer prompt uses the original question and replies in its language (Roman Urdu in English letters).
  - Setting: `CHAT_QUERY_REWRITE` (default true). The threshold stays 0.33.
  - Re-check on real data:
    - 34 Roman Urdu in-course questions: 33 passed (31 direct, 2 via rewrite). One miss is "Qarardad-e-Maqasid", which the model left untranslated.
    - 28 wrong questions: 0 passed. The best score after rewrite was 0.284.
- LLM: Groq `openai/gpt-oss-120b` (`GROQ_MODEL`, chosen by the user after the live test). Notes/summary context is up to 40,000 characters per call (longer documents are map-reduced); quiz samples of long documents stay at 12,000.
- Chat answers are plain text (user preference, 2026-12-26: Markdown looked robotic). `rag.SYSTEM_RULES` asks for plain, natural sentences in short paragraphs with no Markdown (no #, * or **, lines starting with - or *, ---, tables); steps only as 1. 2. 3. `rag.plain_answer` also cleans every chat answer before it is saved and returned, and old answers when history is read: it removes heading marks, bold/italic marks, --- lines, table separator rows and backticks, turns line-start - * + into "• " and table rows into comma text, and never changes text inside code blocks (only the ``` lines go). Citations [n] stay. Notes, summaries and quizzes are not affected. Live check passed on 2026-12-26 (confirmed by the user): with the real Groq model in the running app, chat answers came back as plain text.
- Manual "Sync now" (`POST /api/courses/{id}/sync`, 5-min cooldown) is an addition the user approved; it is not in the SRS.
- Hide class: an SRS addition the user approved (2026-12-26). Classroom's own "hidden classes" are not in the Classroom API (no field for it), and archived classes are already left out because EDNOVA imports only `courseStates=ACTIVE`. So EDNOVA has its own per-user setting, with no new Google scope.
  - Stored as `hidden` / `hidden_at` on the user's own course record, so no other user sees it; account deletion removes it with the course records. A course refresh from Google keeps it.
  - `GET /api/courses` leaves hidden courses out by default (sidebar, extension); `?include_hidden=true` returns all with a `hidden` flag (dashboard, Settings, course page).
  - Owner only (NFR-05): `PATCH /api/courses/{id}` `{hidden}` and `POST /api/courses/visibility` `{hide, show}` (all IDs checked first, nothing changes on any error; the same ID in both lists is 400).
  - Hidden courses are never synced (scheduler and `sync_user_courses` skip them, "Sync now" is 409 `course_hidden`), and their indexed data stays. After unhide they sync in the next scheduler cycle that finds them due.
  - Website: tile ⋮ menu "Hide class"; collapsed "Hidden classes (N)" under the tiles with "Unhide"; Settings "Classes on EDNOVA" checkbox list (labels show "Name, Section X" so same-name classes differ) saved in one request. Pages send `notifyCoursesChanged()` (`web/lib/courseEvents.js`) so the sidebar reloads. A hidden course page still opens from its link, marked Hidden.
  - Extension: hidden courses are not listed; a hidden default course opens the course list and the default is kept.
- Website Materials tab: an addition the user approved (2026-12-26), not an explicit SRS requirement; it matches the extension's Materials tab. The course page tabs are Chat, Quiz, Notes & summaries, Materials.
  - `web/components/MaterialsPanel.jsx` reads the existing `GET /api/courses/{id}/documents` (indexed documents only; no new endpoint, no backend change). Each row shows the kind label (`lib/materials.js` `materialKind`, same labels as the extension's `src/materials.js`), the title and "Open" in a new tab with `rel="noopener noreferrer"`.
  - Link safety: `safeMaterialLink` shows a link only if it is `https:` on `classroom.google.com`, `drive.google.com` or `docs.google.com` (the only hosts in our synced data), with no user/password in the URL; anything else (javascript:, data:, http:, other sites) shows no link. The extension's Materials tab uses the same check (`extension/src/materials.js` `safeMaterialLink`). Chat/notes/quiz source links use it too (web `SourceList` in `StudyShared.jsx`, extension `Sources.jsx`): an unsafe link shows only the title.
  - States: skeleton while loading (`.skeleton` in `ui.css`), "No materials indexed yet." when empty, an error notice with Try again. No search or filter yet.
- M-08 Performance dashboard (FR-031 to FR-035, UC-13, API-14, BR-09), decided with the user on 2026-12-26. Website only (no extension until the user asks). Not built for now: the Figure 4.16 extras (study time, materials viewed, meetings activity, learning goals, report download, monthly history) and an all-courses overview; one course at a time.
  - TBD-07 engagement score (project team assumption; supervisor approval is still pending, so change only the weights if it comes back different): chat activity 30%, quiz performance 40%, assignment completion 30% (`WEIGHTS_VERSION` in `performance_service`).
    - Chat activity: user questions in the chosen range, 10 or more = 100.
    - Quiz performance: average percent of scored attempts in the range (attempts waiting for self-check are left out).
    - Assignment completion: turned in or returned / assignments whose due date has passed (in the range). Assignments with no due date are left out.
    - A missing part (no scored quiz, no Google submission data, nothing due yet) is never given a made-up value (UT-09): the other weights are re-scaled and the UI says "based on 2 of 3 parts". No part at all: no score.
    - Enough activity = at least 3 chat questions or 1 scored quiz; otherwise the dashboard says "Not enough activity yet" and shows no score, topics or recommendations.
  - Weak topics, database only (no LLM): the topic is the material name. A quiz uses the title of the document it was made from, otherwise the typed topic. A chat answer counts once, for its top source document. Weak = quiz average below 60%, or 3+ questions on a topic with no quiz yet ("asked often, not tested yet"). Strong = quiz average 80% or more. Questions EDNOVA could not answer from course material are counted separately.
  - Assignment status (FR-032): `courseWork.list` plus `courseWork.studentSubmissions.list` (`courseWorkId=-`, `userId=me`), saved during the course sync in `assignments`. Scope `classroom.coursework.me.readonly` is already in `CLASSROOM_SCOPES` (Google reports it back as `classroom.student-submissions.me.readonly`), so no new scope and no new consent. The UI shows Google's own submission state, a "Late" mark only when Google says so, and "Not turned in by due date" when the due date has passed and the state is not turned in or returned. Grades only when Google gives `assignedGrade`; anything Google does not give shows "Not available" (BR-09). If Google refuses submissions for a course (403/404), that course shows "Not available from Google Classroom" and the rest of the dashboard still works. A failed submissions call never fails the knowledge-base sync.
  - Endpoints: API-14 `GET /api/performance/courses/{id}?range=7d|30d|90d|all` (database only; saves a `performance_snapshots` record per user-course) and `POST /api/performance/courses/{id}/recommendations` (an addition: FR-034 Groq call, rate limited, saved on the snapshot; failure is 502 and the metrics stay). Recommendations get only aggregates (topic names, averages, counts, assignment titles/due dates/states), never chat text (SEC-03), carry `AI_LABEL` (BR-08), and are not generated when activity is insufficient. Owner only (NFR-05); a hidden course is 409 `course_hidden`.
  - Charts are hand-written inline SVG and CSS bars using the design tokens (no chart package), each with an accessible label and a hidden data table.
  - Live check passed on 2026-12-26 (confirmed by the user): the performance dashboard worked in the running app with real data.
- TBD-04 meetings (M-04), decided with the user:
  - Signaling: a FastAPI WebSocket in the same backend (`/ws/meetings/{id}`). It checks the EDNOVA JWT and meeting membership on connect (NFR-05), and host actions (mute, remove, end) are enforced there (BR-06). No third-party signaling service.
  - Topology: mesh peer-to-peer, at most 6 participants per meeting; the 7th gets a clear "meeting is full" error.
  - ICE: Google public STUN plus a free TURN tier (e.g. Metered.ca). TURN settings live only in `backend/.env` (`TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL`) and are served only to meeting members by `GET /api/meetings/{id}/ice-servers`; never hardcoded in a client. Without TURN, STUN only, and failed connections show a clear error.
  - The meeting room is a website page (`/meetings/{link}`); the extension opens it. In-meeting chat uses WebRTC data channels (FR-016); the participant list and timer come from the server.
  - Build a PoC first (two participants, audio/video over the WebSocket signaling, tested on two networks). Camera/mic need HTTPS off localhost, so the two-device test uses a temporary HTTPS tunnel: ask the user before starting any tunnel, never print `.env` values, and stop the tunnel right after the test. Build the full M-04 only after the PoC tests pass (user rule). The WebRTC integration test is IT-04.
  - IT-04 passed on 2026-12-25 (confirmed by the user): laptop + phone over temporary Cloudflare HTTPS tunnels, test database `ednova_poc` with two email/password test accounts, STUN only (no TURN). Both devices saw and heard each other on the same Wi-Fi and with the phone on mobile data; the laptop's screen share reached the phone's stage; the phone showed the "screen sharing not supported" message. The full M-04 (host controls) may now be built.
  - Host controls (FR-017), decided with the user:
    - End is API-12 `POST /api/meetings/{id}/end`. Remove and mute are additions FR-017 asks for but the SRS does not list: `POST /api/meetings/{id}/participants/{user_id}/remove` and `.../mute`. All three check the host on the server (BR-06): non-host 403, host on themselves 400, user not in the meeting 404, ended meeting 410.
    - The REST call drives the WebSocket: end sends every socket error `meeting_ended` and closes it with 4410; remove sends everyone `peer_removed`, then closes the removed socket with 4403; mute sends only that user `muted_by_host`. The hub also refuses joins that race with an end or a removal.
    - After a host mute the user may unmute again (Google Meet behaviour, privacy).
    - Figure 4.14: no Gmail/Classroom share for now (copy link only); the EDNOVA AI tile comes with M-05.
  - Waiting room (Figure 4.14 scene 2): an addition to the SRS text (no FR/BR covers it), built with the user's approval.
    - The create form has "Enable waiting room", on by default (`waiting_room` on API-10). Meetings without the field have no waiting room.
    - Until the host admits them, a waiting user gets nothing from the meeting, all checked on the server: no ICE/TURN servers (`/ice-servers` 403 `waiting_for_host`), an empty participant list in API-11 (`needs_admission: true`), no signaling (their `signal` gets `not_admitted`, nobody sees them as a peer), so no chat, and no participant record, so M-05 notes are never shown to them.
    - Host only (BR-06; non-host 403): `POST /api/meetings/{id}/waiting/{user_id}/admit` (409 `meeting_full` when 6 are in), `.../deny`, and `POST /api/meetings/{id}/waiting-room` `{enabled}`. Turning it off lets waiting people in while there is room; turning it on admits the people already inside.
    - WebSocket: the waiting socket gets `waiting`; the host gets `waiting_list` on every change (also on joining late). Admit sends `admitted`; the client then fetches ICE servers and sends `ready`, and only then the normal join runs. Deny sends `admission_denied` and closes with 4406.
    - Decided with the user: on by default; once admitted, the user rejoins that meeting without waiting; a denied user may ask again (the host uses Remove to block); the host can switch it on/off during the meeting. A removed user cannot wait again. Ending the meeting closes waiting sockets too.
    - Device test passed on 2026-12-26 (confirmed by the user): laptop (host) + phone (guest) over temporary Cloudflare HTTPS tunnels, test database `ednova_poc` with the two email/password test accounts, real service keys blanked. Ask to join, deny and ask again, admit, rejoin without waiting, cancel, switching the waiting room off, a meeting without a waiting room, end and remove all worked. The tunnels and test servers were stopped right after.
- M-04 must cover (user checklist; FR-013 to FR-017, UC-09/UC-10, API-10/11/12, Figure 4.14). Every item needs a test:
  - FR-013 / API-10 `POST /api/courses/{id}/meetings`: an owned course gets a meeting with a unique, unguessable share link; the creator becomes host. If creation fails (error, 429), show an error with retry and never show a link.
  - FR-014 / API-11 `GET /api/meetings/{id}`: a valid active link joins; an invalid link (404) and an ended link (410) show a clear, different message; a full room (6) shows "meeting is full". Joining needs an EDNOVA sign-in so the participant can be recorded.
  - FR-015: camera on/off, mic mute/unmute, screen share/stop. Controls show the real media state. If permission is denied, explain why and join with chat and listen-only audio (UC-10 3a). Stopping a share (button or the browser's own "Stop sharing") stops the screen tracks and releases the stream.
  - FR-016: live participant list and session timer from the server; in-meeting chat over WebRTC data channels, visible to current participants; network/connection errors are shown (signaling drop, peer connection failed).
  - FR-017 / API-12 `POST /api/meetings/{id}/end`: only the host can mute a participant, remove a participant or end the meeting, checked on the server (BR-06); non-hosts get 403. A removed user is disconnected and cannot rejoin with the same link. Ending closes the meeting for everyone and the link then returns 410.
  - Removal must also tear down the mesh: the server tells every remaining participant, and each of them closes its RTCPeerConnection to the removed user and drops that user's tile and streams; the removed client closes all its peer connections and stops its local tracks. Tests: backend WebSocket test (others get the removal event, the removed socket is closed, a rejoin is refused) and a web unit test (the client closes that peer connection); the live IT-04 check confirms the tile disappears on every device.
  - Participant record: save every user who joined, with join/leave times, on the meeting document (`participants`, plus `started_at`/`ended_at`). M-05 notes are shown only to these participants (FR-021, FR-022).
  - Figure 4.14 differences to raise with the user, not build silently (the waiting room is now built, see above): share via Gmail/Google Classroom (scene 3; Classroom sharing would need a write scope), the scene 5 caption saying the meeting runs inside the extension (decided: website room opened by the extension), and the EDNOVA AI tile (M-05, BR-07).

Still undecided in the SRS: the Whisper streaming/chunk strategy, the payment provider (Stripe or PayPal) and its plans, the supervisor's approval of the engagement-score weights (TBD-07; the project team assumption is recorded above), the retention policy and hosting. Don't silently pick one. Propose a choice to the user, and once confirmed, record it here.

## Build order
Work in this order:
1. Foundation
2. M-02 Auth/GCR and the basic website
3. M-03 Knowledge base sync
4. M-01 RAG chat and study tools
5. M-07 Extension v1
6. M-04 Meetings (do a WebRTC PoC first)
7. M-05 Notetaker
8. M-08 Analytics
9. The rest of M-06 (search/export, subscription last)

## Git
Hosted on GitHub. Commit directly to `main` (no feature-branch/PR flow).
