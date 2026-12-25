// Design tokens ki jaanch (web aur extension ke design tests yahi use karte hain): CSS block parse karna aur
// WCAG contrast nikalna (NFR-12: achha contrast).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const DESIGN_DIR = dirname(fileURLToPath(import.meta.url));

/** design/ ki ek file ka text. */
export function readDesignFile(name) {
  return readFileSync(join(DESIGN_DIR, name), "utf8");
}

/** CSS mein `selector {` ke baad wale pehle block ke `--name: value` (sirf seedhe custom properties). */
export function readVars(css, selector) {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`selector not found: ${selector}`);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  const vars = {};
  for (const match of body.matchAll(/--([\w-]+):\s*([^;]+);/g))
    vars[match[1]] = match[2].trim();
  return vars;
}

/** #rrggbb ki relative luminance (WCAG 2.x). */
function luminance(hex) {
  const value = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(value.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Do rangon ka contrast ratio (1 se 21). */
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// [foreground, background, minimum]: text 4.5:1, borders/focus (non-text UI) 3:1
export const CONTRAST_PAIRS = [
  ["color-text", "color-bg", 4.5],
  ["color-text", "color-surface", 4.5],
  ["color-text", "color-surface-2", 4.5],
  ["color-muted", "color-bg", 4.5],
  ["color-muted", "color-surface", 4.5],
  ["color-muted", "color-surface-2", 4.5],
  ["color-primary", "color-surface", 4.5],
  ["color-primary", "color-bg", 4.5],
  ["color-on-primary", "color-primary", 4.5],
  ["color-on-primary", "color-primary-hover", 4.5],
  ["color-on-primary-soft", "color-primary-soft", 4.5],
  ["color-on-navy", "color-navy", 4.5],
  ["color-on-navy-muted", "color-navy", 4.5],
  ["color-accent-on-navy", "color-navy", 4.5],
  // EDNOVA logo: navy "E" on the teal tile (top bar of the website and the extension)
  ["color-navy", "color-accent-on-navy", 4.5],
  ["color-on-bubble-user", "color-bubble-user", 4.5],
  ["color-on-navy-muted", "color-bubble-user", 4.5],
  ["color-success", "color-surface", 4.5],
  ["color-success", "color-success-soft", 4.5],
  ["color-warning", "color-surface", 4.5],
  ["color-warning", "color-warning-soft", 4.5],
  ["color-danger", "color-surface", 4.5],
  ["color-danger", "color-danger-soft", 4.5],
  ["color-text", "color-danger-soft", 4.5],
  ["color-text", "color-warning-soft", 4.5],
  ["color-info", "color-surface", 4.5],
  ["color-surface", "color-danger", 4.5],
  ["color-border-strong", "color-surface", 3],
  ["color-border-strong", "color-bg", 3],
  ["color-focus", "color-surface", 3],
  ["color-focus", "color-bg", 3],
];
