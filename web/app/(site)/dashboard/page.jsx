"use client";

import { useRouter } from "next/navigation";
import { useCallback } from "react";
import Dashboard from "@/components/Dashboard";

/** Dashboard page (FR-023); session na ho to sign in par bhejta hai. */
export default function DashboardPage() {
  const router = useRouter();
  const toLogin = useCallback(() => router.replace("/login"), [router]);
  return (
    <main className="page">
      <Dashboard onSignedOut={toLogin} />
    </main>
  );
}
