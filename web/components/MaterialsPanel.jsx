"use client";

import { useCallback, useEffect, useState } from "react";
import Icon from "@/components/meeting/Icon";
import { apiRequest } from "@/lib/api";
import { materialKind, safeMaterialLink } from "@/lib/materials";

const SKELETON_ROWS = 4;

/** Loading ke dauran khaali rows (skeleton); screen reader ko "Loading materials…" sunai deta hai. */
function MaterialsSkeleton() {
  return (
    <div role="status">
      <span className="visually-hidden">Loading materials…</span>
      <ul className="material-list" aria-hidden="true">
        {Array.from({ length: SKELETON_ROWS }, (_, i) => (
          <li key={i} className="material-item">
            <span className="skeleton skeleton-chip" />
            <span className="skeleton skeleton-title" />
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Course page ka Materials tab (user-approved addition, extension ke Materials tab ke barabar; UI-07 /
 * Figure 4.17 ki course materials list). Maujooda endpoint `GET /api/courses/{id}/documents` se sirf
 * indexed materials aate hain (unsupported/failed nahi). Har material: qism ka label, title, aur "Open"
 * jo sirf safe Google link (https + allowlisted host) par naye tab mein khulta hai. Session expire ho to
 * onSignedOut().
 */
export default function MaterialsPanel({ courseId, onSignedOut }) {
  const [state, setState] = useState({ status: "loading" });

  /** Course ke indexed materials laata hai. */
  const load = useCallback(async () => {
    setState({ status: "loading" });
    try {
      const data = await apiRequest(`/api/courses/${courseId}/documents`);
      setState({ status: "ready", documents: data.documents });
    } catch (err) {
      if (err.status === 401) {
        onSignedOut();
        return;
      }
      setState({ status: "error", message: err.message });
    }
  }, [courseId, onSignedOut]);

  useEffect(() => {
    load();
  }, [load]);

  if (state.status === "loading") return <MaterialsSkeleton />;
  if (state.status === "error") {
    return (
      <div className="notice error stack" role="alert">
        <p>Could not load the course materials. {state.message}</p>
        <button type="button" className="secondary" onClick={load}>
          Try again
        </button>
      </div>
    );
  }
  if (state.documents.length === 0) {
    return (
      <p className="muted">
        No materials indexed yet. They appear here after the course content is
        updated.
      </p>
    );
  }
  return (
    <section className="stack" aria-labelledby="materials-heading">
      <h2 id="materials-heading">
        Indexed materials ({state.documents.length})
      </h2>
      <ul className="material-list">
        {state.documents.map((doc) => {
          const href = safeMaterialLink(doc.link);
          return (
            <li key={doc.id} className="material-item">
              <span className="chip">{materialKind(doc)}</span>
              <span className="material-title">{doc.title}</span>
              {href && (
                <a
                  className="material-open"
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Open ${doc.title} in a new tab`}
                >
                  Open
                  <Icon name="external" size={16} />
                </a>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
