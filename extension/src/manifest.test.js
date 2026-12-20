import { describe, expect, it } from "vitest";
import { buildManifest, originOf } from "./manifest";

describe("buildManifest (CON-02, CON-04, FR-027)", () => {
  const manifest = buildManifest({
    apiUrl: "https://api.ednova.example.com/",
    webUrl: "https://ednova.example.com/dashboard",
  });

  it("is a Manifest V3 extension with a module background worker", () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.background).toEqual({
      service_worker: "background.js",
      type: "module",
    });
    expect(manifest.action.default_popup).toBe("index.html");
  });

  it("only talks to the EDNOVA backend and only accepts messages from the website", () => {
    expect(manifest.host_permissions).toEqual([
      "https://api.ednova.example.com/*",
    ]);
    expect(manifest.externally_connectable).toEqual({
      matches: ["https://ednova.example.com/*"],
    });
  });

  it("asks only for storage (no tabs, cookies or identity permission)", () => {
    expect(manifest.permissions).toEqual(["storage"]);
  });

  it("uses the origin of a URL", () => {
    expect(originOf("http://localhost:3000/extension/connect")).toBe(
      "http://localhost:3000",
    );
  });
});
