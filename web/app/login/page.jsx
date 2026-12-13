"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import AuthForm from "@/components/AuthForm";

/** Sign-in page (UC-02): kamyabi par dashboard. */
export default function LoginPage() {
  const router = useRouter();
  return (
    <main className="narrow stack">
      <h1>Sign in to EDNOVA</h1>
      <AuthForm mode="login" onSuccess={() => router.push("/dashboard")} />
      <p>
        New to EDNOVA? <Link href="/register">Create an account</Link>
      </p>
    </main>
  );
}
