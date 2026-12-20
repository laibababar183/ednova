"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "@/lib/api";
import { EXTENSION_ID } from "@/lib/config";
import { rememberReturnTo } from "@/lib/returnTo";

// Website -> extension message ki qism; extension ka background worker isi ko pehchanta hai.
export const SIGN_IN_MESSAGE = "ednova:extension-sign-in";
const PAGE_PATH = "/extension/connect";
const NOT_FOUND_MESSAGE =
  "The EDNOVA extension was not found. Install or enable it in Chrome (or another Chromium browser), then reload this page.";

/**
 * Extension ko message bhejta hai (Chrome `externally_connectable`). Extension na mile to reject.
 * Sirf wahi extension sun sakta hai jis ki ID di gayi ho, aur wo bhi sirf website ke origin se.
 */
export function sendToExtension(extensionId, message) {
  const runtime =
    typeof window !== "undefined" ? window.chrome?.runtime : undefined;
  if (!extensionId || !runtime?.sendMessage) {
    return Promise.reject(new Error(NOT_FOUND_MESSAGE));
  }
  return new Promise((resolve, reject) => {
    try {
      runtime.sendMessage(extensionId, message, (response) => {
        if (runtime.lastError || !response) {
          reject(new Error(NOT_FOUND_MESSAGE));
        } else {
          resolve(response);
        }
      });
    } catch {
      reject(new Error(NOT_FOUND_MESSAGE));
    }
  });
}

/**
 * Extension sign-in page (FR-027, UC-02 1a, CON-03): website par signed-in user button dabata hai,
 * backend ek-baar wala code deta hai (2 minute) aur website use extension ko bhejti hai. Extension us code
 * se apna EDNOVA session leta hai. Google token kabhi extension tak nahi jata (BR-01).
 * Sign in na ho to login ke baad isi page par wapas aate hain.
 */
export default function ExtensionConnect({
  extensionId = EXTENSION_ID,
  send = sendToExtension,
}) {
  const [state, setState] = useState({ status: "loading" });

  /** Website ka session check karta hai. */
  const load = useCallback(async () => {
    try {
      const user = await apiRequest("/api/auth/me");
      setState({ status: "ready", user });
    } catch (err) {
      if (err.status === 401) {
        rememberReturnTo(PAGE_PATH);
        setState({ status: "signed_out" });
      } else {
        setState({ status: "error", message: err.message });
      }
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  /** Code mangta hai aur extension ko deta hai; extension ka jawab dikhata hai. */
  async function connect() {
    setState((prev) => ({ ...prev, status: "connecting", message: null }));
    try {
      const { code } = await apiRequest("/api/auth/extension-code", {
        method: "POST",
      });
      const reply = await send(extensionId, { type: SIGN_IN_MESSAGE, code });
      if (reply.ok) {
        setState((prev) => ({ ...prev, status: "connected" }));
      } else {
        setState((prev) => ({
          ...prev,
          status: "ready",
          message:
            reply.message ||
            "The extension could not sign in. Please try again.",
        }));
      }
    } catch (err) {
      if (err.status === 401) {
        rememberReturnTo(PAGE_PATH);
        setState({ status: "signed_out" });
        return;
      }
      setState((prev) => ({ ...prev, status: "ready", message: err.message }));
    }
  }

  if (state.status === "loading")
    return (
      <p className="loading" role="status">
        Loading…
      </p>
    );
  if (state.status === "signed_out") {
    return (
      <div className="stack">
        <p>Sign in to EDNOVA first, then you can connect the extension.</p>
        <Link className="button" href="/login">
          Sign in
        </Link>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <p className="alert" role="alert">
        {state.message}
      </p>
    );
  }
  if (state.status === "connected") {
    return (
      <div className="stack">
        <p role="status">
          The EDNOVA extension is signed in as {state.user.email}. You can close
          this tab and open EDNOVA from the browser toolbar.
        </p>
      </div>
    );
  }
  return (
    <div className="stack">
      <p>
        Sign the EDNOVA browser extension in as{" "}
        <strong>{state.user.email}</strong>? The extension gets its own EDNOVA
        session; your Google account stays connected only on the website.
      </p>
      {state.message && (
        <p className="alert" role="alert">
          {state.message}
        </p>
      )}
      <div className="row">
        <button
          type="button"
          onClick={connect}
          disabled={state.status === "connecting"}
        >
          {state.status === "connecting" ? "Connecting…" : "Connect extension"}
        </button>
        <Link href="/dashboard">Not now</Link>
      </div>
    </div>
  );
}
