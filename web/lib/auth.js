// Login token ko browser mein rakhta hai. TBD-09 faisla: EDNOVA JWT localStorage mein.
// Google OAuth token yahan kabhi nahi aata; wo sirf backend par rehta hai (BR-01).
const TOKEN_KEY = "ednova_token";

/** Saved EDNOVA session token deta hai, na ho ya storage band ho to null. */
export function getToken() {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

/** Login ke baad session token save karta hai. */
export function setToken(token) {
  try {
    window.localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Storage band ho (private mode) to session sirf is page tak chalega
  }
}

/** Sign out ya expired session par token mita deta hai. */
export function clearToken() {
  try {
    window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage band ho to mitane ko kuch nahi
  }
}
