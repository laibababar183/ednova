import { describe, expect, it } from "vitest";
import { describeGoogleResult } from "./googleResult";

/** Query string se URLSearchParams banata hai. */
const params = (query) => new URLSearchParams(query);

describe("describeGoogleResult", () => {
  it("recognises a Google sign-in code", () => {
    expect(describeGoogleResult(params("code=abc"))).toMatchObject({
      kind: "login",
      code: "abc",
    });
  });

  it("reports how many courses were imported", () => {
    expect(
      describeGoogleResult(params("status=connected&mode=connect&courses=3"))
        .message,
    ).toContain("3 courses imported");
    expect(
      describeGoogleResult(params("status=connected&courses=1")).message,
    ).toContain("1 course imported");
  });

  it("explains when no courses were found or loading failed (UC-03 exceptions)", () => {
    expect(
      describeGoogleResult(params("status=connected&courses=0")).message,
    ).toContain("No active");
    expect(
      describeGoogleResult(params("status=connected&courses=error")).message,
    ).toContain("try reconnecting");
  });

  it("explains a cancelled consent and offers the right retry", () => {
    const result = describeGoogleResult(params("error=denied&mode=connect"));
    expect(result.kind).toBe("error");
    expect(result.message).toContain("cancelled");
    expect(result.retry).toBe("connect");
    expect(describeGoogleResult(params("error=invalid_state")).retry).toBe(
      "login",
    );
  });

  it("falls back to a generic message for unknown errors", () => {
    expect(describeGoogleResult(params("error=whatever")).message).toContain(
      "Something went wrong",
    );
  });
});
