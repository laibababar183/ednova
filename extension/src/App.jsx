import { useCallback, useEffect, useMemo, useState } from "react";
import { EXPIRED_MESSAGE, apiRequest } from "./api";
import ErrorNotice from "./components/ErrorNotice";
import Header from "./components/Header";
import CourseView from "./components/CourseView";
import Home from "./components/Home";
import SignedOut from "./components/SignedOut";
import { WEB_URL } from "./config";
import { SessionContext } from "./session-context";
import { SESSION_KEY, clearSession, getSession } from "./session";

/** Website ka extension sign-in page naye tab mein kholta hai (CON-03: sign in sirf website par). */
export function openWebsiteSignIn() {
  globalThis.chrome.tabs.create({ url: `${WEB_URL}/extension/connect` });
}

/**
 * Extension popup (FR-027).
 * - Session na ho: website par sign in ka button (UC-02 1a).
 * - Session ho: backend se /api/auth/me check; 401 (expire / account delete) par sign-in screen
 *   "session expired" message ke saath (FT-12); network error par "Try again" (API errors recoverable).
 * Session website se mile code ke zariye background worker save karta hai, is liye popup storage sunta hai.
 */
export default function App({ openSignIn = openWebsiteSignIn }) {
  const [state, setState] = useState({ status: "loading" });
  // Signed-in popup ke andar ka screen: course list, ya ek chuna hua course
  const [openCourse, setOpenCourse] = useState(null);

  /** Saved session aur backend par us ki jaanch. */
  const load = useCallback(async () => {
    const session = await getSession();
    if (!session) {
      setOpenCourse(null);
      setState((prev) => ({ status: "signed_out", notice: prev.notice }));
      return;
    }
    setState({ status: "loading" });
    try {
      const user = await apiRequest("/api/auth/me");
      setState({ status: "signed_in", user });
    } catch (err) {
      if (err.status === 401) {
        setState({ status: "signed_out", notice: EXPIRED_MESSAGE });
      } else {
        setState({ status: "error", message: err.message });
      }
    }
  }, []);

  useEffect(() => {
    load();
    const storageEvents = globalThis.chrome.storage.onChanged;
    /** Session badle (website se sign in / sign out) to popup dobara parhta hai. */
    function onChanged(changes, area) {
      if (area === "local" && SESSION_KEY in changes) load();
    }
    storageEvents.addListener(onChanged);
    return () => storageEvents.removeListener(onChanged);
  }, [load]);

  /** Sign out: sirf extension ka session mitta hai (website ka session alag hai). */
  const signOut = useCallback(async () => {
    await clearSession();
    setOpenCourse(null);
    setState({ status: "signed_out" });
  }, []);

  /** Andar ke screens ke liye: 401 par sign-in screen; baaqi errors ka message wapas (screen khud dikhaye). */
  const handleError = useCallback((err) => {
    if (err.status === 401) {
      setOpenCourse(null);
      setState({ status: "signed_out", notice: EXPIRED_MESSAGE });
      return null;
    }
    return err.message;
  }, []);

  const context = useMemo(
    () =>
      state.status === "signed_in"
        ? { user: state.user, signOut, handleError }
        : null,
    [state, signOut, handleError],
  );

  return (
    <div className="popup">
      <Header
        user={state.status === "signed_in" ? state.user : null}
        onSignOut={signOut}
      />
      <main className="content">
        {state.status === "loading" && <p role="status">Loading…</p>}
        {state.status === "signed_out" && (
          <SignedOut notice={state.notice} onSignIn={openSignIn} />
        )}
        {state.status === "error" && (
          <div className="stack">
            <ErrorNotice message={state.message} onRetry={load} />
            <button type="button" className="link" onClick={signOut}>
              Sign out
            </button>
          </div>
        )}
        {state.status === "signed_in" && (
          <SessionContext.Provider value={context}>
            {openCourse ? (
              <CourseView
                course={openCourse}
                onBack={() => setOpenCourse(null)}
              />
            ) : (
              <Home onOpenCourse={setOpenCourse} />
            )}
          </SessionContext.Provider>
        )}
      </main>
    </div>
  );
}
