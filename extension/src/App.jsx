import { useEffect, useState } from "react";
import { checkBackendHealth } from "./health";

/** Extension popup. Abhi backend status dikhata hai; course selector aur quick chat M-07 mein aayenge (FR-027). */
export default function App() {
  const [state, setState] = useState({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    checkBackendHealth().then((result) => {
      if (!cancelled)
        setState(result.ok ? { status: "ok" } : { status: "error" });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main style={{ padding: 16, fontFamily: "system-ui, sans-serif" }}>
      <h1 style={{ fontSize: 18, margin: "0 0 8px" }}>EDNOVA</h1>
      {state.status === "loading" && <p role="status">Checking backend…</p>}
      {state.status === "ok" && <p role="status">Backend connected.</p>}
      {state.status === "error" && (
        <p role="status">Backend is not reachable.</p>
      )}
    </main>
  );
}
