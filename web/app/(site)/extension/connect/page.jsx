"use client";

import ExtensionConnect from "@/components/ExtensionConnect";

/** Extension sign-in page (FR-027, UC-02 1a): extension ka "Sign in" button yahi kholta hai. */
export default function ExtensionConnectPage() {
  return (
    <main className="narrow stack">
      <h1>Connect the EDNOVA extension</h1>
      <ExtensionConnect />
    </main>
  );
}
