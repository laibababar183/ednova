"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback } from "react";
import GoogleResult from "@/components/GoogleResult";
import { takeReturnTo } from "@/lib/returnTo";

/** Query params parh kar GoogleResult dikhata hai; sign-in kamyab ho to dashboard ya yaad rakha page (M-07). */
function GoogleResultFromUrl() {
  const params = useSearchParams();
  const router = useRouter();
  const goToDashboard = useCallback(
    () => router.replace(takeReturnTo("/dashboard")),
    [router],
  );
  return <GoogleResult params={params} onSignedIn={goToDashboard} />;
}

/** Google OAuth ke baad backend browser ko yahan bhejta hai (API-04). */
export default function GoogleCallbackPage() {
  return (
    <main className="narrow stack">
      <h1>Google account</h1>
      <Suspense
        fallback={
          <p className="loading" role="status">
            Loading…
          </p>
        }
      >
        <GoogleResultFromUrl />
      </Suspense>
    </main>
  );
}
