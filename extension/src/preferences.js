// FR-030: extension ki preferences chrome.storage.local mein (sirf is browser mein; koi token ya course data
// nahi). Theme aur notification is browser ki pasand hain aur sign out ke baad bhi rehti hain. Default course
// user ke hisaab se hai: kisi aur user ke liye lagoo nahi hota.
export const PREFS_KEY = "ednova_prefs";
export const THEMES = ["system", "light", "dark"];
export const DEFAULT_PREFS = {
  // Default light, website jaisa (user ka faisla); jinhon ne khud theme chuni un ki setting wahi rehti hai
  theme: "light",
  // M-05 mein "meeting notes ready" notification isi par chalegi; permission tab hi maangi jayegi
  notifyMeetingNotes: true,
  defaultCourse: null, // { userId, courseId }
};

/** chrome.storage.local (tests mein fake). */
function storage() {
  return globalThis.chrome.storage.local;
}

/** Saved value ko jaanch kar poori preferences banata hai (ghalat/purani value default par). */
export function normalizePrefs(saved) {
  const prefs = { ...DEFAULT_PREFS };
  if (!saved || typeof saved !== "object") return prefs;
  if (THEMES.includes(saved.theme)) prefs.theme = saved.theme;
  if (typeof saved.notifyMeetingNotes === "boolean")
    prefs.notifyMeetingNotes = saved.notifyMeetingNotes;
  const dc = saved.defaultCourse;
  if (dc && typeof dc.userId === "string" && typeof dc.courseId === "string") {
    prefs.defaultCourse = { userId: dc.userId, courseId: dc.courseId };
  }
  return prefs;
}

/** Saved preferences (na hon to defaults). */
export async function getPrefs() {
  const data = await storage().get(PREFS_KEY);
  return normalizePrefs(data?.[PREFS_KEY]);
}

// Saves ek ke baad ek: jaldi jaldi kai tabdeeliyan hon to koi doosri ko mita na de
let pending = Promise.resolve();

/** Kuch preferences badal kar save karta hai (pichle save ke baad); poori nayi preferences wapas. */
export function updatePrefs(changes) {
  const run = pending.then(async () => {
    const prefs = normalizePrefs({ ...(await getPrefs()), ...changes });
    await storage().set({ [PREFS_KEY]: prefs });
    return prefs;
  });
  pending = run.catch(() => undefined);
  return run;
}

/** Is user ka default course ID, warna null. */
export function defaultCourseFor(prefs, userId) {
  return prefs.defaultCourse?.userId === userId
    ? prefs.defaultCourse.courseId
    : null;
}

/** Theme popup par lagata hai: light/dark ke liye <html data-theme>, system ke liye attribute hata deta hai. */
export function applyTheme(theme, root = globalThis.document?.documentElement) {
  if (!root) return;
  if (theme === "light" || theme === "dark")
    root.setAttribute("data-theme", theme);
  else root.removeAttribute("data-theme");
}
