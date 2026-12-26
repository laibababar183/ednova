import { describe, expect, it } from "vitest";
import { materialKind, safeMaterialLink } from "./materials";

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

describe("safeMaterialLink (same check as the website)", () => {
  it.each([
    "https://classroom.google.com/c/abc/m/123/details",
    "https://drive.google.com/file/d/xyz/view",
    "https://docs.google.com/document/d/xyz/edit",
  ])("keeps %s", (link) => {
    expect(safeMaterialLink(link)).toBe(link);
  });

  it.each([
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "http://drive.google.com/file/d/xyz/view",
    "https://evil.example.com/drive.google.com",
    "https://drive.google.com.evil.example.com/x",
    "https://drive.google.com@evil.example.com/x",
    "https://user:pass@drive.google.com/x",
    "https://google.com/x",
    "//drive.google.com/x",
    "not a url",
    "",
    null,
    undefined,
    42,
  ])("hides %j", (link) => {
    expect(safeMaterialLink(link)).toBeNull();
  });
});
