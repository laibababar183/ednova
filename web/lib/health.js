import { API_URL } from "./config";

/**
 * Backend ke /health ko call karta hai aur nateeja deta hai (SRS 5.5 health check, NFR-11 friendly errors).
 * Kabhi throw nahi karta: { ok: true, data } ya { ok: false } wapas karta hai.
 */
export async function checkBackendHealth(fetchImpl = fetch, baseUrl = API_URL) {
  try {
    const response = await fetchImpl(`${baseUrl}/health`);
    if (!response.ok) return { ok: false };
    return { ok: true, data: await response.json() };
  } catch {
    return { ok: false };
  }
}
