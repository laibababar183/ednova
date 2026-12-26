import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import Sources from "./Sources";

afterEach(() => cleanup());

/** Ek source jis ka link diya gaya ho. */
const source = (index, title, link) => ({ index, title, link, cited: true });

describe("Sources links (UC-04 sources, same safe-link check as Materials)", () => {
  it("opens safe Google links in a new tab with noopener noreferrer", () => {
    render(
      <Sources
        sources={[
          source(1, "MPI lecture", "https://docs.google.com/document/d/x/edit"),
        ]}
      />,
    );
    const link = screen.getByRole("link", { name: "MPI lecture" });
    expect(link.getAttribute("href")).toBe(
      "https://docs.google.com/document/d/x/edit",
    );
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("shows only the title for javascript:, http: and other-site links", () => {
    render(
      <Sources
        sources={[
          source(1, "Script link", "javascript:alert(1)"),
          source(2, "Plain http", "http://drive.google.com/file/d/x"),
          source(3, "Other site", "https://evil.example.com/x"),
        ]}
      />,
    );
    expect(screen.getByText(/Script link/)).toBeTruthy();
    expect(screen.getByText(/Other site/)).toBeTruthy();
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });
});
