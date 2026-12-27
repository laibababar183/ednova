import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONTRAST_PAIRS,
  contrast,
  readDesignFile,
  readVars,
} from "../../design/checks.mjs";

// Is app ki copy (npm run tokens) aur design/ ka asal: ek hi design system dono apps mein.
// Tests app ke folder se chalte hain (npm test), is liye path cwd se.
const COPY_DIR = join(process.cwd(), "src/design");

describe("design system (NFR-12, SRS 4.5)", () => {
  it.each(["tokens.css", "ui.css"])(
    "%s copy matches design/ (run npm run tokens)",
    (file) => {
      expect(readFileSync(join(COPY_DIR, file), "utf8")).toBe(
        readDesignFile(file),
      );
    },
  );

  const css = readDesignFile("tokens.css");
  const light = readVars(css, ":root");
  const dark = readVars(css, ':root[data-theme="dark"]');
  const system = readVars(css, ':root:not([data-theme="light"])');

  it("system dark mode uses exactly the dark colors", () => {
    expect(system).toEqual(dark);
  });

  it("the always-dark meeting room theme uses exactly the dark colors (M-04)", () => {
    expect(readVars(css, ".theme-dark")).toEqual(dark);
  });

  it.each([
    ["light", light],
    ["dark", { ...light, ...dark }],
  ])("%s colors meet WCAG AA contrast", (_name, vars) => {
    const failures = CONTRAST_PAIRS.filter(
      ([fg, bg, min]) => contrast(vars[fg], vars[bg]) < min,
    ).map(
      ([fg, bg, min]) =>
        `${fg} on ${bg}: ${contrast(vars[fg], vars[bg]).toFixed(2)} < ${min}`,
    );
    expect(failures).toEqual([]);
  });

  it("uses the bundled fonts with system fallbacks, never remote fonts", () => {
    expect(light["font-sans"]).toMatch(
      /^"Plus Jakarta Sans Variable", "Inter Variable", Inter,/,
    );
    expect(css + readDesignFile("ui.css")).not.toMatch(
      /fonts\.googleapis|@import url|https?:\/\//,
    );
  });
});
