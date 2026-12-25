"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import AuthForm from "@/components/AuthForm";
import { takeReturnTo } from "@/lib/returnTo";

/** Sign-in page (UC-02): kamyabi par dashboard, ya yaad rakha page (jaise extension connect, M-07). */
export default function LoginPage() {
  const router = useRouter();
  return (
    <main className="narrow stack">
      <h1>Sign in to EDNOVA</h1>
      <AuthForm
        mode="login"
        onSuccess={() => router.push(takeReturnTo("/dashboard"))}
      />
      <p>
        New to EDNOVA? <Link href="/register">Create an account</Link>
      </p>
    </main>
  );
}
