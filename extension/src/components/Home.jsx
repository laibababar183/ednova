import { useSession } from "../session-context";

/** Signed-in popup ka pehla screen (FR-027). Course list aur chat agle steps mein yahin judte hain. */
export default function Home() {
  const { user } = useSession();
  return (
    <section className="stack">
      <h1>Hi, {user.name}</h1>
      <p className="muted">EDNOVA is connected to your account.</p>
    </section>
  );
}
