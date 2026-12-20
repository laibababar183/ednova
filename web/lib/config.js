// Backend ka base URL (CI-01). Sirf public setting hai, koi secret nahi (BR-01).
export const API_URL =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

// M-07: Chrome extension ki ID (chrome://extensions se). Public hai, secret nahi; website isi extension
// ko ek-baar wala sign-in code bhejti hai (FR-027, UC-02 1a).
export const EXTENSION_ID = process.env.NEXT_PUBLIC_EXTENSION_ID || "";
