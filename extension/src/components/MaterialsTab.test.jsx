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
    link: "https://drive.example.com/d1",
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
    expect(links[0].getAttribute("href")).toBe("https://drive.example.com/d1");
    expect(links[0].getAttribute("target")).toBe("_blank");
    expect(links[0].getAttribute("rel")).toContain("noopener");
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
});
