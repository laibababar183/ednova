import { describe, expect, it } from "vitest";
import { materialKind, safeMaterialLink } from "./materials";

describe("materials helpers (Materials tab, user-approved addition)", () => {
  it("labels files by type and Classroom items by kind, like the extension", () => {
    expect(materialKind({ mime_type: "application/pdf" })).toBe("PDF");
    expect(
      materialKind({
        mime_type:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      }),
    ).toBe("Word");
    expect(
      materialKind({
        mime_type:
          "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      }),
    ).toBe("PowerPoint");
    expect(materialKind({ mime_type: "image/png" })).toBe("File");
    expect(materialKind({ source_type: "assignment" })).toBe("Assignment");
    expect(materialKind({ source_type: "announcement" })).toBe("Announcement");
    expect(materialKind({ source_type: "material" })).toBe("Material");
    expect(materialKind({})).toBe("Item");
  });

  it("keeps only https links on the Google hosts in our data", () => {
    for (const link of [
      "https://classroom.google.com/c/abc/m/123/details",
      "https://drive.google.com/file/d/xyz/view",
      "https://docs.google.com/document/d/xyz/edit",
    ]) {
      expect(safeMaterialLink(link)).toBe(link);
    }
  });

  it("hides javascript:, data:, http: and other-site links", () => {
    for (const link of [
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
    ]) {
      expect(safeMaterialLink(link)).toBeNull();
    }
  });
});
