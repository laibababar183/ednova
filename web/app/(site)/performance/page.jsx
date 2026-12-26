"use client";

import { useRouter } from "next/navigation";
import { useCallback } from "react";
import PerformanceDashboard from "@/components/PerformanceDashboard";

/** M-08 performance dashboard page (UC-13); `?course=` chuni hui class. Session na ho to sign in. */
export default function PerformancePage({ searchParams }) {
  const router = useRouter();
  const toLogin = useCallback(() => router.replace("/login"), [router]);
  const selectCourse = useCallback(
    (id) => router.replace(`/performance?course=${encodeURIComponent(id)}`),
    [router],
  );
  const course =
    typeof searchParams?.course === "string" ? searchParams.course : null;
  return (
    <main className="page">
      <PerformanceDashboard
        courseId={course}
        onSelectCourse={selectCourse}
        onSignedOut={toLogin}
      />
    </main>
  );
}
