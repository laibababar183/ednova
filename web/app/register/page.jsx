"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import AuthForm from "@/components/AuthForm";

/** Register page (UC-01): kamyabi par dashboard. */
export default function RegisterPage() {
  const router = useRouter();
  return (
    <main className="narrow stack">
      <h1>Create your EDNOVA account</h1>
      <AuthForm mode="register" onSuccess={() => router.push("/dashboard")} />
      <p>
        Already have an account? <Link href="/login">Sign in</Link>
      </p>
    </main>
  );
}
