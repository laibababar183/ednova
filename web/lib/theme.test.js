import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_THEME,
  THEME_KEY,
  THEME_SCRIPT,
  applyTheme,
  getTheme,
  saveTheme,
} from "./theme";

const root = () => document.documentElement;

beforeEach(() => {
  window.localStorage.clear();
  root().removeAttribute("data-theme");
});

describe("website theme (default dark, like the extension)", () => {
  it("defaults to dark and ignores unknown values", () => {
    expect(DEFAULT_THEME).toBe("dark");
    expect(getTheme()).toBe("dark");
    window.localStorage.setItem(THEME_KEY, "purple");
    expect(getTheme()).toBe("dark");
  });

  it("saves the choice in this browser and applies it to <html>", () => {
    expect(saveTheme("light")).toBe("light");
    expect(root().getAttribute("data-theme")).toBe("light");
    expect(getTheme()).toBe("light");
    saveTheme("system");
    expect(root().hasAttribute("data-theme")).toBe(false);
    saveTheme("dark");
    expect(root().getAttribute("data-theme")).toBe("dark");
    applyTheme("anything");
    expect(root().getAttribute("data-theme")).toBe("dark");
  });

  it("the head script applies the saved theme before paint, dark when nothing is saved", () => {
    const run = () => new Function(THEME_SCRIPT)();
    run();
    expect(root().getAttribute("data-theme")).toBe("dark");
    window.localStorage.setItem(THEME_KEY, "light");
    run();
    expect(root().getAttribute("data-theme")).toBe("light");
    window.localStorage.setItem(THEME_KEY, "system");
    run();
    expect(root().hasAttribute("data-theme")).toBe(false);
  });
});
