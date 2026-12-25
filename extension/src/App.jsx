import { useCallback, useEffect, useMemo, useState } from "react";
import { EXPIRED_MESSAGE, apiRequest } from "./api";
import ErrorNotice from "./components/ErrorNotice";
import Header from "./components/Header";
import CourseView from "./components/CourseView";
import Home from "./components/Home";
import SettingsView from "./components/SettingsView";
import SignedOut from "./components/SignedOut";
import { WEB_URL } from "./config";
import { SessionContext } from "./session-context";
import {
  PREFS_KEY,
  applyTheme,
  defaultCourseFor,
  getPrefs,
  updatePrefs,
} from "./preferences";
import { SESSION_KEY, clearSession, getSession } from "./session";

/** Website ka extension sign-in page naye tab mein kholta hai (CON-03: sign in sirf website par). */
export function openWebsiteSignIn() {
  globalThis.chrome.tabs.create({ url: `${WEB_URL}/extension/connect` });
}

/**
 * FR-030: popup khulne par pehla screen. User ka default course ho to wahi course khulta hai; wo course ab na
 * mile (404) to default hata diya jata hai; koi aur masla ho to course list (popup rukta nahi).
 * Hide class (user-approved addition): website par hidden ki gayi class popup mein nahi khulti (course list
 * aati hai); default ki setting rehti hai, taake unhide karne par wo phir seedha khule.
 */
export async function startView(user) {
  const courseId = defaultCourseFor(await getPrefs(), user.id);
  if (!courseId) return { name: "home" };
  try {
    const course = await apiRequest(
      `/api/courses/${encodeURIComponent(courseId)}`,
    );
    if (course.hidden) return { name: "home" };
    return { name: "course", course };
  } catch (err) {
    if (err.status === 404) await updatePrefs({ defaultCourse: null });
    return { name: "home" };
  }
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
  // Signed-in popup ke andar ka screen: course list, ek chuna hua course, ya settings (FR-030)
  const [view, setView] = useState({ name: "home" });

  /** Saved session aur backend par us ki jaanch. */
  const load = useCallback(async () => {
    const session = await getSession();
    if (!session) {
      setView({ name: "home" });
      setState((prev) => ({ status: "signed_out", notice: prev.notice }));
      return;
    }
    setState({ status: "loading" });
    try {
      const user = await apiRequest("/api/auth/me");
      setView(await startView(user));
      setState({ status: "signed_in", user });
    } catch (err) {
      if (err.status === 401) {
        setState({ status: "signed_out", notice: EXPIRED_MESSAGE });
      } else {
        setState({ status: "error", message: err.message });
      }
    }
  }, []);

  /** FR-030: theme popup khulte hi aur badalte hi lagta hai. */
  useEffect(() => {
    getPrefs().then((prefs) => applyTheme(prefs.theme));
  }, []);

  useEffect(() => {
    load();
    const storageEvents = globalThis.chrome.storage.onChanged;
    /** Session badle (website se sign in / sign out) to popup dobara parhta hai. */
    function onChanged(changes, area) {
      if (area !== "local") return;
      if (SESSION_KEY in changes) load();
      if (PREFS_KEY in changes)
        getPrefs().then((prefs) => applyTheme(prefs.theme));
    }
    storageEvents.addListener(onChanged);
    return () => storageEvents.removeListener(onChanged);
  }, [load]);

  /** Sign out: sirf extension ka session mitta hai (website ka session alag hai). */
  const signOut = useCallback(async () => {
    await clearSession();
    setView({ name: "home" });
    setState({ status: "signed_out" });
  }, []);

  /** Andar ke screens ke liye: 401 par sign-in screen; baaqi errors ka message wapas (screen khud dikhaye). */
  const handleError = useCallback((err) => {
    if (err.status === 401) {
      setView({ name: "home" });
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
        onOpenSettings={
          state.status === "signed_in" && view.name !== "settings"
            ? () => setView({ name: "settings" })
            : null
        }
      />
      <main className="content">
        {state.status === "loading" && (
          <p className="loading" role="status">
            Loading…
          </p>
        )}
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
            {view.name === "course" && (
              <CourseView
                key={view.course.id}
                course={view.course}
                onBack={() => setView({ name: "home" })}
              />
            )}
            {view.name === "settings" && (
              <SettingsView onBack={() => setView({ name: "home" })} />
            )}
            {view.name === "home" && (
              <Home
                onOpenCourse={(course) => setView({ name: "course", course })}
              />
            )}
          </SessionContext.Provider>
        )}
      </main>
    </div>
  );
}
