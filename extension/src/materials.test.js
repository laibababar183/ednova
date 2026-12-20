import { describe, expect, it } from "vitest";
import { materialKind } from "./materials";

describe("materialKind", () => {
  it.each([
    [{ mime_type: "application/pdf" }, "PDF"],
    [
      {
        mime_type:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
      "Word",
    ],
    [
      {
        mime_type:
          "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      },
      "PowerPoint",
    ],
    [{ mime_type: "application/vnd.google-apps.document" }, "Google Doc"],
    [{ mime_type: "text/plain" }, "Text"],
    [{ mime_type: "application/x-other" }, "File"],
    [{ mime_type: null, source_type: "announcement" }, "Announcement"],
    [{ mime_type: null, source_type: "assignment" }, "Assignment"],
    [{ mime_type: null, source_type: "material" }, "Material"],
    [{}, "Item"],
  ])("%j -> %s", (doc, label) => {
    expect(materialKind(doc)).toBe(label);
  });
});
