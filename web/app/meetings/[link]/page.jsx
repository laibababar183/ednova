"use client";

import { useParams, useRouter } from "next/navigation";
import { useCallback } from "react";
import MeetingRoom from "@/components/MeetingRoom";

/**
 * Meeting room page (M-04, FR-014): link token URL mein; session na ho to sign in par bhejta hai.
 * Ye route `(site)` group se bahar hai, is liye site ka header nahi aata aur room poori screen leta hai.
 */
export default function MeetingPage() {
  const { link } = useParams();
  const router = useRouter();
  const toLogin = useCallback(() => router.replace("/login"), [router]);
  return (
    <main>
      <MeetingRoom link={String(link)} onSignedOut={toLogin} />
    </main>
  );
}
