// Sign in ke baad user ko wapas kisi page par bhejna (jaise /extension/connect). sessionStorage mein rehta hai,
// is liye Google sign-in ke redirect ke baad bhi isi tab mein yaad rehta hai. Sirf allowlist wale path,
// takay koi link user ko bahar ki website par na bhej sake (open redirect).
const KEY = "ednova_return_to";
const ALLOWED = new Set(["/extension/connect"]);

/** Path allowlist mein hai ya nahi. */
function isAllowed(path) {
  return typeof path === "string" && ALLOWED.has(path);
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
