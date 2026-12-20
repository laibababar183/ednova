import { API_URL } from "./config";
import { saveSession } from "./session";

// Website -> extension sign-in message (web/components/ExtensionConnect.jsx isi qism ka message bhejta hai)
export const SIGN_IN_MESSAGE = "ednova:extension-sign-in";
const MAX_CODE_LENGTH = 200;
const GENERIC_ERROR = "The extension could not sign in. Please try again.";

/** Ek-baar wala code backend par EDNOVA session se badalta hai (API: POST /api/auth/extension-token). */
export async function exchangeCode(code, fetchImpl = fetch, apiUrl = API_URL) {
  let response;
  try {
    response = await fetchImpl(`${apiUrl}/api/auth/extension-token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
  } catch {
    throw new Error(
      "Cannot reach EDNOVA right now. Check your connection and try again.",
    );
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.access_token) {
    throw new Error(data?.message || GENERIC_ERROR);
  }
  return data;
}

/** Message bhejne wale ka origin (Chrome sender.origin, purane versions mein sender.url se). */
function senderOrigin(sender) {
  if (sender?.origin) return sender.origin;
  try {
    return new URL(sender?.url).origin;
  } catch {
    return null;
  }
}

/**
 * Background worker ka external message handler (FR-027, UC-02 1a). Sirf EDNOVA website ke origin se aaya
 * sign-in code qabool hota hai (manifest ka externally_connectable bhi yahi rokta hai; ye doosri deewar hai).
 * Jawab: { ok: true, email } ya { ok: false, message }. Code ya token kabhi log nahi hota.
 */
export async function handleExternalMessage(
  message,
  sender,
  { webOrigin, exchange = exchangeCode, save = saveSession },
) {
  if (senderOrigin(sender) !== webOrigin) {
    return {
      ok: false,
      message: "This page is not allowed to sign in the extension.",
    };
  }
  const code = message?.code;
  if (
    message?.type !== SIGN_IN_MESSAGE ||
    typeof code !== "string" ||
    !code ||
    code.length > MAX_CODE_LENGTH
  ) {
    return { ok: false, message: GENERIC_ERROR };
  }
  try {
    const session = await save(await exchange(code));
    return { ok: true, email: session.user.email };
  } catch (err) {
    return { ok: false, message: err.message || GENERIC_ERROR };
  }
}
