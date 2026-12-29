import "../../setup-dom";
import { mock } from "bun:test";
import React from "react";

// Local-time timestamp so the tick-formatter assertion is timezone-independent
const SAMPLE_TS = new Date(2026, 1, 15, 9, 5, 7).getTime();

// Mock recharts — DOM-only environment can't render SVG charts.
// XAxis invokes the tickFormatter prop so the time-formatting helper runs.
mock.module("recharts", () => ({
  AreaChart: ({ children, data }: { children: React.ReactNode; data: unknown[] }) =>
    React.createElement("div", { "data-testid": "area-chart", "data-count": data.length }, children),
  Area: (props: Record<string, unknown>) =>
    React.createElement("div", { "data-testid": "area", "data-color": props.stroke, "data-fill": props.fill }),
  XAxis: (props: Record<string, unknown>) =>
    React.createElement(
      "div",
      { "data-testid": "x-axis" },
      typeof props.tickFormatter === "function" ? (props.tickFormatter as (ts: number) => string)(SAMPLE_TS) : null,
    ),
  YAxis: (props: Record<string, unknown>) =>
    React.createElement(
      "div",
      { "data-testid": "y-axis", "data-width": props.width },
      (props.tickFormatter as ((value: number) => string) | undefined)?.(1536),
    ),
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "responsive-container" }, children),
  // Recharts only calls these on hover, which happy-dom cannot trigger, so
  // invoke them directly. recharts 3 widened both signatures: `label` is a
  // ReactNode and `value` is `ValueType | undefined`, so exercise the absent
  // case too rather than only the number the chart normally supplies.
  Tooltip: (props: Record<string, unknown>) => {
    const labelFormatter = props.labelFormatter as ((label: unknown) => string) | undefined;
    const formatter = props.formatter as ((value: unknown) => [string, string]) | undefined;
    return React.createElement(
      "div",
      { "data-testid": "tooltip" },
      React.createElement("span", { "data-testid": "tooltip-label" }, labelFormatter?.(SAMPLE_TS)),
      React.createElement("span", { "data-testid": "tooltip-value" }, formatter?.(42.567)?.[0]),
      React.createElement("span", { "data-testid": "tooltip-value-absent" }, formatter?.(undefined)?.[0]),
    );
  },
}));

const { MetricChart } = await import("@/components/monitoring/tabs/MetricChart");

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";

describe("MetricChart", () => {
  afterEach(() => {
    cleanup();
  });

  test("shows collecting message when data has 0 points", () => {
    const { getByText } = render(<MetricChart data={[]} color="#3b82f6" title="CPU Usage" />);
    expect(getByText("Collecting data for CPU Usage...")).not.toBeNull();
  });

  test("shows collecting message when data has 1 point", () => {
    const { getByText } = render(
      <MetricChart data={[{ timestamp: Date.now(), value: 42 }]} color="#3b82f6" title="Memory" />,
    );
    expect(getByText("Collecting data for Memory...")).not.toBeNull();
  });

  test("does not render chart when data has fewer than 2 points", () => {
    const { queryByTestId } = render(
      <MetricChart data={[{ timestamp: Date.now(), value: 10 }]} color="#f00" title="Test" />,
    );
    expect(queryByTestId("area-chart")).toBeNull();
  });

  test("renders chart when data has 2+ points", () => {
    const data = [
      { timestamp: 1000, value: 10 },
      { timestamp: 2000, value: 20 },
    ];
    const { getByTestId, queryByText } = render(<MetricChart data={data} color="#22c55e" title="Connections" />);
    expect(getByTestId("area-chart")).not.toBeNull();
    expect(getByTestId("responsive-container")).not.toBeNull();
    expect(queryByText(/Collecting data/)).toBeNull();
  });

  test("passes data length to AreaChart", () => {
    const data = [
      { timestamp: 1000, value: 10 },
      { timestamp: 2000, value: 20 },
      { timestamp: 3000, value: 30 },
    ];
    const { getByTestId } = render(<MetricChart data={data} color="#3b82f6" title="QPS" />);
    expect(getByTestId("area-chart").getAttribute("data-count")).toBe("3");
  });

  test("passes color to Area stroke", () => {
    const data = [
      { timestamp: 1000, value: 10 },
      { timestamp: 2000, value: 20 },
    ];
    const { getByTestId } = render(<MetricChart data={data} color="#ef4444" title="Errors" />);
    expect(getByTestId("area").getAttribute("data-color")).toBe("#ef4444");
  });

  test("tooltip formats the timestamp and the value, and survives an absent value", () => {
    const data = [
      { timestamp: SAMPLE_TS, value: 10 },
      { timestamp: SAMPLE_TS + 1000, value: 20 },
    ];
    const { getByTestId } = render(<MetricChart data={data} color="#3b82f6" title="Latency" unit="ms" />);

    expect(getByTestId("tooltip-label").textContent).toBe("09:05:07");
    expect(getByTestId("tooltip-value").textContent).toBe("42.6ms");
    // recharts 3 types the value as `ValueType | undefined`. Reading `.toFixed`
    // off that throws, taking the whole tooltip down with it.
    expect(getByTestId("tooltip-value-absent").textContent).toBe("—");
  });

  test("writes the axis and the tooltip in the format it is given, in place of the unit", () => {
    const data = [
      { timestamp: 1000, value: 10 },
      { timestamp: 2000, value: 20 },
    ];
    const { getByTestId, rerender } = render(<MetricChart data={data} color="#3b82f6" title="Latency" unit="ms" />);
    expect(getByTestId("y-axis").textContent).toBe("1536ms");
    expect(getByTestId("y-axis").getAttribute("data-width")).toBe("35");

    rerender(<MetricChart data={data} color="#3b82f6" title="Memory" format={(value) => `<${value}>`} />);
    expect(getByTestId("y-axis").textContent).toBe("<1536>");
    // A written value such as "316.65 GB" is broken into two lines at a fixed width, and the top one is cut.
    expect(getByTestId("y-axis").getAttribute("data-width")).toBe("auto");
    expect(getByTestId("tooltip-value").textContent).toBe("<42.567>");
    expect(getByTestId("tooltip-value-absent").textContent).toBe("—");
  });

  // An unquoted url() ends at a space or a parenthesis, and a title can be a label an engine chose.
  test("names its gradient without the title, so two charts of one title keep their own", () => {
    const data = [
      { timestamp: 1000, value: 10 },
      { timestamp: 2000, value: 20 },
    ];
    const { container, getAllByTestId } = render(
      <>
        <MetricChart data={data} color="#3b82f6" title="Memory (node a)" />
        <MetricChart data={data} color="#ef4444" title="Memory (node a)" />
      </>,
    );
    const ids = [...container.querySelectorAll("linearGradient")].map((gradient) => gradient.id);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(id).toMatch(/^[^\s()'"\\]+$/);
    expect(getAllByTestId("area").map((area) => area.getAttribute("data-fill"))).toEqual(
      ids.map((id) => `url(#${id})`),
    );
  });

  test("renders all chart sub-components", () => {
    const data = [
      { timestamp: 1000, value: 10 },
      { timestamp: 2000, value: 20 },
    ];
    const { getByTestId } = render(<MetricChart data={data} color="#3b82f6" title="Latency" unit="ms" />);
    expect(getByTestId("x-axis")).not.toBeNull();
    expect(getByTestId("y-axis")).not.toBeNull();
    expect(getByTestId("tooltip")).not.toBeNull();
    expect(getByTestId("area")).not.toBeNull();
  });

  test("uses title in collecting message", () => {
    const { getByText } = render(<MetricChart data={[]} color="#3b82f6" title="Custom Metric" />);
    expect(getByText("Collecting data for Custom Metric...")).not.toBeNull();
  });

  test("defaults unit to empty string", () => {
    const { container } = render(<MetricChart data={[]} color="#3b82f6" title="Test" />);
    // Should render without error (unit defaults to '')
    expect(container).not.toBeNull();
  });

  test("formats axis tick timestamps as HH:MM:SS", () => {
    const data = [
      { timestamp: SAMPLE_TS, value: 10 },
      { timestamp: SAMPLE_TS + 1000, value: 20 },
    ];
    const { getByTestId } = render(<MetricChart data={data} color="#3b82f6" title="Latency" />);
    expect(getByTestId("x-axis").textContent).toBe("09:05:07");
  });
});
