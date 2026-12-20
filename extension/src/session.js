// Extension ka EDNOVA session chrome.storage.local mein (TBD-09). Sirf EDNOVA JWT, expiry aur user ki safe
// info rakhi jati hai; Google ka koi token kabhi nahi (BR-01, BRT-01).
export const SESSION_KEY = "ednova_session";
// Sign out par ye bhi mitta hai (chat conversation IDs, chatStore.js)
const USER_DATA_KEYS = ["ednova_chats"];
// Expiry se itna pehle session ko khatam samjho, takay beech mein request 401 na ho
const EXPIRY_MARGIN_MS = 30 * 1000;

/** chrome.storage.local (tests mein fake). */
function storage() {
  return globalThis.chrome.storage.local;
}

/** Backend ke sign-in jawab se sirf zaroori fields save karta hai. */
export async function saveSession(auth, now = Date.now()) {
  const session = {
    token: auth.access_token,
    expiresAt: now + auth.expires_in * 1000,
    user: { id: auth.user.id, name: auth.user.name, email: auth.user.email },
  };
  await storage().set({ [SESSION_KEY]: session });
  return session;
}

/** Saved session deta hai; na ho ya expire ho chuka ho to null (aur expired ko mita deta hai). */
export async function getSession(now = Date.now()) {
  const data = await storage().get(SESSION_KEY);
  const session = data?.[SESSION_KEY];
  if (!session?.token) return null;
  if (session.expiresAt - EXPIRY_MARGIN_MS <= now) {
    await clearSession();
    return null;
  }
  return session;
}

/** Sign out ya expired session par session aur user ka chhota data (chat IDs) mita deta hai (FT-12). */
export async function clearSession() {
  await storage().remove([SESSION_KEY, ...USER_DATA_KEYS]);
}
