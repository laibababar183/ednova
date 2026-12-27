"use client";

import { useParams, useRouter } from "next/navigation";
import { useCallback } from "react";
import CourseWorkspace from "@/components/CourseWorkspace";

/** Selected course ka page (FR-005, UC-04..UC-07); session na ho to sign in par bhejta hai. */
export default function CoursePage() {
  const { courseId } = useParams();
  const router = useRouter();
  const toLogin = useCallback(() => router.replace("/login"), [router]);
  return (
    <main className="page">
      <CourseWorkspace courseId={String(courseId)} onSignedOut={toLogin} />
    </main>
  );
}
