import Link from "next/link";
import BackendStatus from "@/components/BackendStatus";

/** Landing page: sign in / register ke links aur backend status. */
export default function HomePage() {
  return (
    <main className="narrow stack">
      <h1>EDNOVA</h1>
      <p>AI academic companion for Google Classroom.</p>
      <div className="row">
        <Link className="button" href="/login">
          Sign in
        </Link>
        <Link className="button secondary" href="/register">
          Create account
        </Link>
      </div>
      <BackendStatus />
    </main>
  );
}
