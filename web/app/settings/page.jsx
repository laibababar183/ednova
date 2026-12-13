"use client";

import { useRouter } from "next/navigation";
import { useCallback } from "react";
import SettingsPanel from "@/components/SettingsPanel";

/** Settings page (FR-025); session na ho to sign in par bhejta hai. */
export default function SettingsPage() {
  const router = useRouter();
  const toLogin = useCallback(() => router.replace("/login"), [router]);
  return (
    <main className="page">
      <SettingsPanel onSignedOut={toLogin} />
    </main>
  );
}
