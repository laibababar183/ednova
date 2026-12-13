import { clearToken, getToken } from "./auth";
import { API_URL } from "./config";

const NETWORK_MESSAGE =
  "Cannot reach EDNOVA right now. Check your connection and try again.";
const GENERIC_MESSAGE = "Something went wrong. Please try again.";

/** Backend ka error: status, stable code (jaise "email_taken"), user message aur field errors (NFR-11). */
export class ApiError extends Error {
  constructor(status, code, message, fields = []) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

/**
 * Backend API call karta hai: session token lagata hai, JSON parse karta hai aur error ko ApiError banata hai.
 * 401 par saved token mita deta hai (UC-02: expired session par dobara sign in).
 */
export async function apiRequest(
  path,
  { method = "GET", body, auth = true } = {},
) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (auth) {
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  let response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "network_error", NETWORK_MESSAGE);
  }

  const data = await response.json().catch(() => null);
  if (response.ok) return data;
  if (response.status === 401 && auth) clearToken();
  throw new ApiError(
    response.status,
    data?.error || "request_failed",
    data?.message || GENERIC_MESSAGE,
    data?.fields || [],
  );
}

/** "Sign in with Google" ka backend URL (UC-01 2a). Browser seedha yahan jata hai. */
export function googleSignInUrl() {
  return `${API_URL}/api/auth/google/start`;
}
