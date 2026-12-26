import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SourceList } from "./StudyShared";

afterEach(() => cleanup());

/** Ek source jis ka link diya gaya ho. */
const source = (index, title, link) => ({
  index,
  title,
  link,
  snippet: `${title} snippet`,
  cited: true,
});

describe("SourceList links (UC-04 sources, same safe-link check as Materials)", () => {
  it("opens safe Google links in a new tab with noopener noreferrer", () => {
    render(
      <SourceList
        sources={[
          source(1, "Lecture 7", "https://drive.google.com/file/d/a/view"),
          source(2, "Assignment 2", "https://classroom.google.com/c/1/a/2"),
        ]}
      />,
    );
    const link = screen.getByRole("link", { name: "Lecture 7" });
    expect(link.getAttribute("href")).toBe(
      "https://drive.google.com/file/d/a/view",
    );
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getAllByRole("link")).toHaveLength(2);
  });

  it("shows only the title for javascript:, http: and other-site links", () => {
    render(
      <SourceList
        sources={[
          source(1, "Script link", "javascript:alert(1)"),
          source(2, "Plain http", "http://docs.google.com/document/d/x"),
          source(3, "Other site", "https://evil.example.com/x"),
          source(4, "No link", null),
        ]}
      />,
    );
    for (const title of [
      "Script link",
      "Plain http",
      "Other site",
      "No link",
    ]) {
      expect(screen.getByText(title)).toBeTruthy();
    }
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
  });
});
