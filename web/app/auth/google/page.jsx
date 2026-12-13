"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback } from "react";
import GoogleResult from "@/components/GoogleResult";

/** Query params parh kar GoogleResult dikhata hai; sign-in kamyab ho to dashboard. */
function GoogleResultFromUrl() {
  const params = useSearchParams();
  const router = useRouter();
  const goToDashboard = useCallback(
    () => router.replace("/dashboard"),
    [router],
  );
  return <GoogleResult params={params} onSignedIn={goToDashboard} />;
}

/** Google OAuth ke baad backend browser ko yahan bhejta hai (API-04). */
export default function GoogleCallbackPage() {
  return (
    <main className="narrow stack">
      <h1>Google account</h1>
      <Suspense fallback={<p role="status">Loading…</p>}>
        <GoogleResultFromUrl />
      </Suspense>
    </main>
  );
}
