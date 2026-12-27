"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import ConfirmDialog from "@/components/ConfirmDialog";
import CourseVisibilitySettings from "@/components/CourseVisibilitySettings";
import { apiRequest } from "@/lib/api";
import { clearToken } from "@/lib/auth";
import { DEFAULT_THEME, getTheme, saveTheme } from "@/lib/theme";

// Har destructive action ka confirmation text: kya mitega aur kya bachega (UC-14 step 3, UC-15 step 3)
const ACTIONS = {
  disconnect_google: {
    title: "Disconnect Google?",
    description:
      "EDNOVA will lose access to your Google Classroom and course sync will stop. Your EDNOVA account stays active.",
    confirmLabel: "Disconnect",
  },
  delete_data: {
    title: "Delete all EDNOVA data?",
    description:
      "This permanently deletes your courses, chats, quizzes, notes and analytics stored in EDNOVA, and disconnects Google. Your account stays. This cannot be undone.",
    confirmLabel: "Delete data",
  },
  delete_account: {
    title: "Delete your account?",
    description:
      "This permanently deletes all your EDNOVA data and closes your account. You will be signed out. This cannot be undone.",
    confirmLabel: "Delete account",
  },
};

/**
 * Account settings (FR-025): Google connection, kaun si classes dikhen (Hide class, user-approved addition),
 * theme (website par default light, sirf isi browser mein), notifications, disconnect aur deletion (FR-004).
 * Har destructive action se pehle ConfirmDialog (BR-03). Session expire ho to onSignedOut().
 */
export default function SettingsPanel({ onSignedOut }) {
  const [settings, setSettings] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [pendingAction, setPendingAction] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const [accountDeleted, setAccountDeleted] = useState(false);
  // Website theme (default light; sirf isi browser mein, backend ko nahi jata)
  const [theme, setTheme] = useState(DEFAULT_THEME);
  useEffect(() => setTheme(getTheme()), []);

  /** Backend se settings laata hai (API-15). */
  const load = useCallback(async () => {
    try {
      setSettings(await apiRequest("/api/settings"));
      setLoadError(null);
    } catch (err) {
      if (err.status === 401) {
        onSignedOut();
        return;
      }
      setLoadError(err.message);
    }
  }, [onSignedOut]);

  useEffect(() => {
    load();
  }, [load]);

  /** Email notifications ki preference save karta hai (FR-025: settings persist). */
  async function toggleNotifications(event) {
    const enabled = event.target.checked;
    try {
      const updated = await apiRequest("/api/settings", {
        method: "PATCH",
        body: { preferences: { email_notifications: enabled } },
      });
      setSettings(updated);
      setNotice({ kind: "status", text: "Preferences saved." });
    } catch (err) {
      setNotice({ kind: "alert", text: err.message });
    }
  }

  /** Confirm ke baad API-16 chalata hai; account delete ho to session khatam. */
  async function runPendingAction() {
    const action = pendingAction;
    setBusy(true);
    try {
      const result = await apiRequest("/api/account/data", {
        method: "DELETE",
        body: { action, confirm: action },
      });
      setNotice({
        kind: result.status === "partial" ? "alert" : "status",
        text: result.message,
      });
      if (action === "delete_account" && result.status === "completed") {
        clearToken();
        setAccountDeleted(true);
      } else {
        await load();
      }
    } catch (err) {
      setNotice({ kind: "alert", text: err.message });
    } finally {
      setBusy(false);
      setPendingAction(null);
    }
  }

  if (accountDeleted) {
    return (
      <div className="stack">
        <p role="status">{notice?.text}</p>
        <Link href="/">Back to home</Link>
      </div>
    );
  }
  if (loadError) return <p role="alert">{loadError}</p>;
  if (!settings)
    return (
      <p className="loading" role="status">
        Loading settings…
      </p>
    );

  const google = settings.google;
  const dialog = pendingAction ? ACTIONS[pendingAction] : null;

  return (
    <div className="stack settings-page">
      <header className="row spread page-header">
        <div>
          <h1>Account Settings</h1>
          <p className="muted">
            Manage your linked Google account and stored data.
          </p>
        </div>
        <Link href="/dashboard">Back to dashboard</Link>
      </header>

      {notice && <p role={notice.kind}>{notice.text}</p>}

      <section className="card stack" aria-labelledby="account-heading">
        <h2 id="account-heading">Account</h2>
        <p>
          {settings.user.name} · {settings.user.email}
        </p>
      </section>

      <section className="card stack" aria-labelledby="google-heading">
        <h2 id="google-heading">Google Account Connection</h2>
        {google.status === "not_connected" ? (
          <p>Google is not connected.</p>
        ) : (
          <>
            <p className="overline">Connected account</p>
            <p>
              {google.status === "active"
                ? `Connected as ${google.email}.`
                : `Access to ${google.email} has expired. Reconnect from the dashboard.`}
            </p>
            <button
              type="button"
              className="danger-outline"
              onClick={() => setPendingAction("disconnect_google")}
            >
              Disconnect Google
            </button>
          </>
        )}
      </section>

      <CourseVisibilitySettings onSignedOut={onSignedOut} />

      <section className="card stack" aria-labelledby="appearance-heading">
        <h2 id="appearance-heading">Appearance</h2>
        <div className="field">
          <label htmlFor="theme-select">Theme</label>
          <select
            id="theme-select"
            value={theme}
            onChange={(e) => setTheme(saveTheme(e.target.value))}
          >
            <option value="light">Light (default)</option>
            <option value="dark">Dark</option>
            <option value="system">Same as my device</option>
          </select>
        </div>
        <p className="hint">Saved in this browser only.</p>
      </section>

      <section className="card stack" aria-labelledby="notifications-heading">
        <h2 id="notifications-heading">Notifications</h2>
        <label className="row">
          <input
            type="checkbox"
            checked={settings.preferences.email_notifications}
            onChange={toggleNotifications}
          />
          Email notifications
        </label>
      </section>

      <section className="card stack" aria-labelledby="danger-heading">
        <h2 id="danger-heading">Data Management</h2>
        <p className="muted">
          Delete everything EDNOVA has stored from your courses, or close your
          account completely.
        </p>
        <div className="row">
          <button
            type="button"
            className="secondary"
            onClick={() => setPendingAction("delete_data")}
          >
            Delete all data
          </button>
          <button
            type="button"
            className="danger"
            onClick={() => setPendingAction("delete_account")}
          >
            Delete account
          </button>
        </div>
      </section>

      <ConfirmDialog
        open={Boolean(dialog)}
        title={dialog?.title}
        description={dialog?.description}
        confirmLabel={dialog?.confirmLabel}
        busy={busy}
        onConfirm={runPendingAction}
        onCancel={() => setPendingAction(null)}
      />
    </div>
  );
}
