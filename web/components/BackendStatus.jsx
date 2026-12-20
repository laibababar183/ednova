"use client";

import { useEffect, useState } from "react";
import { checkBackendHealth } from "@/lib/health";

/** Backend connection ka status dikhata hai: loading, connected ya unreachable (NFR-11). */
export default function BackendStatus() {
  const [state, setState] = useState({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    checkBackendHealth().then((result) => {
      if (cancelled) return;
      setState(
        result.ok ? { status: "ok", data: result.data } : { status: "error" },
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (state.status === "loading")
    return (
      <p className="loading" role="status">
        Checking backend…
      </p>
    );
  if (state.status === "error") {
    return (
      <p role="status">
        Backend is not reachable. Start it and refresh the page.
      </p>
    );
  }
  return <p role="status">Backend connected ({state.data.env}).</p>;
}
