"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { apiRequest } from "@/lib/api";
import { setToken } from "@/lib/auth";
import { describeGoogleResult } from "@/lib/googleResult";

// Har ek-baar wale code ki request sirf ek baar jaye. React StrictMode dev mein effect do baar chalata hai;
// doosri baar wahi promise milta hai, warna code pehli request mein use ho kar doosri fail ho jati.
const sessionRequests = new Map();

/** Code ko session se badalne ki request; same code par wahi promise wapas. */
function exchangeCode(code) {
  if (!sessionRequests.has(code)) {
    sessionRequests.set(
      code,
      apiRequest("/api/auth/google/session", {
        method: "POST",
        body: { code },
        auth: false,
      }),
    );
  }
  return sessionRequests.get(code);
}

/**
 * Google callback ka nateeja dikhata hai (UC-01 2a, UC-03).
 * Google sign-in ho to ek-baar wala code session token se badal kar onSignedIn() chalata hai.
 */
export default function GoogleResult({ params, onSignedIn }) {
  const result = useMemo(() => describeGoogleResult(params), [params]);
  const [loginError, setLoginError] = useState(null);

  useEffect(() => {
    if (result.kind !== "login") return;
    let cancelled = false;
    exchangeCode(result.code)
      .then((data) => {
        if (cancelled) return;
        setToken(data.access_token);
        onSignedIn();
      })
      .catch((err) => {
        if (!cancelled) setLoginError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [result, onSignedIn]);

  if (result.kind === "login") {
    return (
      <div className="stack">
        <p role="status">{loginError || result.message}</p>
        {loginError && <Link href="/login">Back to sign in</Link>}
      </div>
    );
  }

  return (
    <div className="stack">
      <p role={result.kind === "error" ? "alert" : "status"}>
        {result.message}
      </p>
      {result.kind === "error" && result.retry === "login" ? (
        <Link href="/login">Back to sign in</Link>
      ) : (
        <Link href="/dashboard">Go to dashboard</Link>
      )}
    </div>
  );
}
