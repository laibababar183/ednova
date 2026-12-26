import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import BarChart, { barPath, niceMax } from "./BarChart";
import TrendLine from "./TrendLine";

describe("charts (M-08, inline SVG, no chart package)", () => {
  afterEach(cleanup);

  it("rounds only the top of a bar and draws nothing for zero", () => {
    expect(barPath(0, 10, 20, 50)).toBe(
      "M0,60 V14 Q0,10 4,10 H16 Q20,10 20,14 V60 Z",
    );
    expect(barPath(0, 10, 20, 0)).toBe("");
  });

  it("picks a clean axis maximum", () => {
    expect(niceMax(0)).toBe(1);
    expect(niceMax(7)).toBe(10);
    expect(niceMax(13)).toBe(20);
    expect(niceMax(42)).toBe(50);
  });

  it("bar chart has a label, a tooltip per bar and a data table", () => {
    render(
      <BarChart
        points={[
          { label: "Dec 25", value: 2, title: "Dec 25: 2 questions" },
          { label: "Dec 26", value: 0, title: "Dec 26: 0 questions" },
        ]}
        ariaLabel="Questions asked per day"
        columns={["Day", "Questions"]}
      />,
    );
    expect(
      screen.getByRole("img", { name: "Questions asked per day" }),
    ).toBeTruthy();
    const bars = screen.getAllByTestId("chart-bar");
    expect(bars[0].querySelector("title").textContent).toBe(
      "Dec 25: 2 questions",
    );
    const table = screen.getByRole("table", {
      name: "Questions asked per day",
    });
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(
      document.querySelectorAll(".chart-bar")[0].getAttribute("d"),
    ).not.toBe("");
  });

  it("trend line draws a line only for two or more points", () => {
    const point = (i, value) => ({
      key: `k${i}`,
      label: `Dec ${i}`,
      value,
      title: `Quiz ${i}: ${value}%`,
    });
    const { rerender } = render(
      <TrendLine
        points={[point(1, 40)]}
        ariaLabel="Quiz scores"
        columns={["Quiz", "Score"]}
      />,
    );
    expect(document.querySelector(".chart-line")).toBeNull();
    expect(screen.getAllByTestId("chart-dot")).toHaveLength(1);
    rerender(
      <TrendLine
        points={[point(1, 40), point(2, 90)]}
        ariaLabel="Quiz scores"
        columns={["Quiz", "Score"]}
      />,
    );
    expect(document.querySelector(".chart-line")).not.toBeNull();
    expect(
      screen.getByRole("table", { name: "Quiz scores" }).textContent,
    ).toContain("90%");
  });
});
