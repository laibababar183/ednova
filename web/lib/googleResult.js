// Backend Google callback ke baad /auth/google?... par bhejta hai; ye params ko user message mein badalta hai
// (UC-03 exceptions: wajah batana aur retry/reconnect ka option).

const ERROR_MESSAGES = {
  denied: "You cancelled the Google permission screen. Nothing was connected.",
  missing_scopes:
    "EDNOVA needs permission to read your Google Classroom courses. Please try again and allow all requested permissions.",
  invalid_state:
    "This Google sign-in link is no longer valid. Please try again.",
  provider_error:
    "Google is not responding right now. Please try again in a moment.",
  email_not_verified:
    "Your Google email address is not verified, so it cannot be used to sign in.",
  account_unavailable:
    "This EDNOVA account is not available. Please contact support.",
};

/**
 * Callback params se nateeja banata hai.
 * Returns { kind: "login" | "connected" | "error", message, code?, retry? }.
 */
export function describeGoogleResult(params) {
  const code = params.get("code");
  if (code) return { kind: "login", message: "Signing you in…", code };

  if (params.get("status") === "connected") {
    const courses = params.get("courses");
    let message = "Google Classroom connected.";
    if (courses === "error") {
      message +=
        " We could not load your courses yet. Please try reconnecting in a moment.";
    } else if (courses === "0") {
      message +=
        " No active Google Classroom courses were found for this account.";
    } else if (courses) {
      message += ` ${courses} course${courses === "1" ? "" : "s"} imported.`;
    }
    return { kind: "connected", message };
  }

  const error = params.get("error");
  return {
    kind: "error",
    message:
      ERROR_MESSAGES[error] ||
      "Something went wrong with Google. Please try again.",
    retry: params.get("mode") === "connect" ? "connect" : "login",
  };
}
