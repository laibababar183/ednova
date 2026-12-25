// Website theme (user ka manzoor kiya faisla): default dark, extension jaisa. Pasand sirf isi browser mein
// (localStorage) rehti hai; backend ko kuch nahi jata. Rang design/tokens.css ke maujooda tokens se aate hain:
// <html data-theme="dark|light">, aur "system" par attribute hat jata hai (OS ki setting).

export const THEME_KEY = "ednova_theme";
export const THEMES = ["dark", "light", "system"];
export const DEFAULT_THEME = "dark";

/** Saved theme; na ho ya ghalat ho to dark. */
export function getTheme(storage = globalThis.localStorage) {
  try {
    const saved = storage?.getItem(THEME_KEY);
    return THEMES.includes(saved) ? saved : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

/** Theme <html> par lagata hai: dark/light ke liye data-theme, system ke liye attribute hata deta hai. */
export function applyTheme(theme, root = globalThis.document?.documentElement) {
  if (!root) return;
  if (theme === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme === "light" ? "light" : "dark");
}

/** Theme save karke foran lagata hai (Settings ka option). */
export function saveTheme(theme, storage = globalThis.localStorage) {
  const value = THEMES.includes(theme) ? theme : DEFAULT_THEME;
  try {
    storage?.setItem(THEME_KEY, value);
  } catch {
    // storage band ho to bhi is page par theme lag jaye
  }
  applyTheme(value);
  return value;
}

// Page paint hone se pehle chalne wala chhota script (root layout ke <head> mein), taake light ki jhalak na aaye.
export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem(${JSON.stringify(THEME_KEY)});var r=document.documentElement;if(t==="system"){r.removeAttribute("data-theme")}else{r.setAttribute("data-theme",t==="light"?"light":"dark")}}catch(e){}})();`;
