import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import MaterialsTab from "./MaterialsTab";

afterEach(() => cleanup());

const DOCS = [
  {
    id: "d1",
    title: "MPI_Distributed_Programming.pptx",
    source_type: "material",
    mime_type:
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    link: "https://drive.google.com/file/d/d1/view",
    chunk_count: 12,
  },
  {
    id: "d2",
    title: "Assignment 2",
    source_type: "assignment",
    mime_type: null,
    link: null,
    chunk_count: 1,
  },
];

describe("MaterialsTab (UI-07 course materials)", () => {
  it("lists indexed materials with their kind and a safe link", () => {
    render(<MaterialsTab documents={DOCS} error={null} onRetry={vi.fn()} />);
    expect(
      screen.getByRole("heading", { name: "Indexed materials (2)" }),
    ).toBeTruthy();
    expect(screen.getByText("PowerPoint")).toBeTruthy();
    expect(screen.getByText("Assignment")).toBeTruthy();
    const links = screen.getAllByRole("link", { name: "Open" });
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe(
      "https://drive.google.com/file/d/d1/view",
    );
    expect(links[0].getAttribute("target")).toBe("_blank");
    expect(links[0].getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("shows loading, empty and error states", () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <MaterialsTab documents={null} error={null} onRetry={onRetry} />,
    );
    expect(screen.getByRole("status").textContent).toBe("Loading materials…");
    rerender(<MaterialsTab documents={[]} error={null} onRetry={onRetry} />);
    expect(screen.getByText(/No indexed materials yet/)).toBeTruthy();
    rerender(
      <MaterialsTab
        documents={null}
        error="Cannot reach EDNOVA right now."
        onRetry={onRetry}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalled();
  });

  it("hides the Open link for javascript:, http: and other-site links", () => {
    const unsafe = [
      "javascript:alert(1)",
      "http://drive.google.com/file/d/x/view",
      "https://evil.example.com/x",
      "data:text/html,hi",
    ].map((link, i) => ({
      id: `u${i}`,
      title: `Unsafe ${i}`,
      source_type: "material",
      mime_type: null,
      link,
      chunk_count: 1,
    }));
    render(
      <MaterialsTab
        documents={[DOCS[0], ...unsafe]}
        error={null}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByText("Unsafe 0")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Open" })).toHaveLength(1);
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
    expect(document.querySelector('a[href^="http:"]')).toBeNull();
    expect(document.querySelector('a[href^="data:"]')).toBeNull();
  });
});
