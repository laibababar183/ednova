import { API_URL } from "./config";
import { clearSession, getSession } from "./session";

// User ko dikhne wale generic messages (NFR-11: koi stack trace ya provider ki detail nahi)
export const NETWORK_MESSAGE =
  "Cannot reach EDNOVA right now. Check your connection and try again.";
export const EXPIRED_MESSAGE =
  "Your EDNOVA session has expired. Sign in again on the website.";
const GENERIC_MESSAGE = "Something went wrong. Please try again.";

/** Backend ka error: status, stable code aur user message (NFR-11). */
export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * EDNOVA backend ko call karta hai (CON-04: extension sirf isi REST API se baat karta hai).
 * Session token lagata hai; 401 par session mita deta hai taake popup sign-in dikhaye (UC-02 1a, FT-12).
 * Token kabhi log nahi hota.
 */
export async function apiRequest(
  path,
  { method = "GET", body } = {},
  { fetchImpl = fetch, apiUrl = API_URL } = {},
) {
  const session = await getSession();
  if (!session) throw new ApiError(401, "session_expired", EXPIRED_MESSAGE);

  const headers = { Authorization: `Bearer ${session.token}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let response;
  try {
    response = await fetchImpl(`${apiUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "network_error", NETWORK_MESSAGE);
  }

  const data = await response.json().catch(() => null);
  if (response.ok) return data;
  if (response.status === 401) {
    await clearSession();
    throw new ApiError(401, "session_expired", EXPIRED_MESSAGE);
  }
  throw new ApiError(
    response.status,
    data?.error || "request_failed",
    data?.message || GENERIC_MESSAGE,
  );
}
