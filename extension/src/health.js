import { API_URL } from "./config";

/**
 * Backend ke /health ko call karta hai (CON-04: extension sirf backend API use karta hai).
 * Kabhi throw nahi karta: { ok: true, data } ya { ok: false } wapas karta hai (NFR-11).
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
