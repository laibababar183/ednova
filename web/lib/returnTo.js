// Sign in ke baad user ko wapas kisi page par bhejna (jaise /extension/connect). sessionStorage mein rehta hai,
// is liye Google sign-in ke redirect ke baad bhi isi tab mein yaad rehta hai. Sirf allowlist wale path,
// takay koi link user ko bahar ki website par na bhej sake (open redirect).
const KEY = "ednova_return_to";
const ALLOWED = new Set(["/extension/connect"]);
// M-04: meeting link (FR-014) ka path; token sirf URL-safe characters (backend secrets.token_urlsafe)
const MEETING_PATH = /^\/meetings\/[A-Za-z0-9_-]{1,64}$/;

/** Path allowlist mein hai ya meeting room ka path hai. */
function isAllowed(path) {
  return (
    typeof path === "string" && (ALLOWED.has(path) || MEETING_PATH.test(path))
  );
}

/** Login ke baad wapas aane ka path yaad rakhta hai (sirf allowlist wala). */
export function rememberReturnTo(path) {
  if (!isAllowed(path)) return;
  try {
    window.sessionStorage.setItem(KEY, path);
  } catch {
    // Storage band ho to user dashboard par chala jayega
  }
}

/** Yaad rakha path ek dafa deta hai aur mita deta hai; na ho to fallback. */
export function takeReturnTo(fallback = "/dashboard") {
  try {
    const path = window.sessionStorage.getItem(KEY);
    window.sessionStorage.removeItem(KEY);
    return isAllowed(path) ? path : fallback;
  } catch {
    return fallback;
  }
}
