// Chrome MV3 manifest build ke waqt .env se banta hai (CON-02), takay API aur website ke URL hardcoded na hon.

/** URL ka origin (scheme + host + port); manifest match patterns ke liye. */
export function originOf(url) {
  return new URL(url).origin;
}

/**
 * Extension ka manifest.
 * - host_permissions: sirf EDNOVA backend (CON-04: koi aur server nahi, MongoDB/Pinecone direct nahi).
 * - externally_connectable: sirf EDNOVA website extension ko sign-in code bhej sakti hai (FR-027, UC-02 1a).
 * - permissions: sirf storage (EDNOVA session aur preferences, TBD-09); Google token kabhi nahi (BR-01).
 */
export function buildManifest({ apiUrl, webUrl, version = "0.1.0" }) {
  return {
    manifest_version: 3,
    name: "EDNOVA",
    version,
    description: "AI academic companion for Google Classroom.",
    action: { default_popup: "index.html", default_title: "EDNOVA" },
    background: { service_worker: "background.js", type: "module" },
    permissions: ["storage"],
    host_permissions: [`${originOf(apiUrl)}/*`],
    externally_connectable: { matches: [`${originOf(webUrl)}/*`] },
  };
}
