import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ACTIVITY_RANGE_PRESETS,
  activityBarLayout,
  activityCsv,
  activityDayKey,
  activityStats,
  buildActivityRows,
  parseActivityDayKey,
  resolveActivityRange,
  TokenActivityDashboard,
} from "../src/renderer/src/components/TokenActivity.js";
import type { DayBucket } from "../src/renderer/src/usageLocal.js";

const unfiltered = { provider: null, model: null };

function bucket(date: string, totalTokens: number): DayBucket {
  const dim = { totalTokens, costUsd: totalTokens / 1000, costKnown: true };
  return {
    date,
    turns: totalTokens > 0 ? 1 : 0,
    inputTokens: totalTokens * 0.8,
    outputTokens: totalTokens * 0.2,
    totalTokens,
    costUsd: dim.costUsd,
    costKnown: true,
    byProvider: { openai: dim },
    byModel: { model: dim },
    byPair: { "openai:model": dim },
  };
}

describe("preset ranges", () => {
  const now = new Date(2026, 8, 18, 23, 59); // 18 Sep 2026, local

  it.each([
    { preset: 7, first: "2026-09-12" },
    { preset: 30, first: "2026-08-20" },
    { preset: 365, first: "2025-09-19" },
  ] as const)("last $preset days ends today, inclusive, zeros included", ({ preset, first }) => {
    const rows = buildActivityRows([], unfiltered, now, preset);
    expect(rows).toHaveLength(preset);
    expect(rows[0]?.key).toBe(first);
    expect(rows[rows.length - 1]?.key).toBe("2026-09-18");
    expect(rows.every((row) => row.tokens === 0)).toBe(true);
    // Consecutive local calendar days, each at local midnight.
    for (let i = 1; i < rows.length; i += 1) {
      const prev = rows[i - 1]!.date;
      expect(rows[i]?.key).toBe(
        activityDayKey(new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + 1)),
      );
      expect(rows[i]?.date.getHours()).toBe(0);
    }
    const resolved = resolveActivityRange(preset, now);
    expect(resolved).toMatchObject({ startKey: first, endKey: "2026-09-18", days: preset });
  });

  it("defaults to the 365-day window and exposes exactly the 7/30/365 presets", () => {
    expect(ACTIVITY_RANGE_PRESETS).toEqual([7, 30, 365]);
    expect(buildActivityRows([], unfiltered, now)).toHaveLength(365);
  });

  it("includes the first day of the window and excludes the day before it", () => {
    const days = [bucket("2026-09-11", 100), bucket("2026-09-12", 10), bucket("2026-09-18", 1)];
    const week = buildActivityRows(days, unfiltered, now, 7);
    expect(week.reduce((sum, row) => sum + row.tokens, 0)).toBe(11);
    expect(activityStats(week, now)).toMatchObject({ total: 11, peak: 10, today: 1 });
    expect(activityStats(week, now).dailyAvg).toBeCloseTo(11 / 7, 9);
    const month = buildActivityRows(days, unfiltered, now, 30);
    expect(month.reduce((sum, row) => sum + row.tokens, 0)).toBe(111);
    expect(activityStats(month, now).dailyAvg).toBeCloseTo(111 / 30, 9);
  });
});

describe("calendar edges", () => {
  it("crosses a month edge and a short February without skipping or repeating a day", () => {
    // 1 Mar 2026; Feb 2026 has 28 days, so 7 days back starts 23 Feb.
    const rows = buildActivityRows([], unfiltered, new Date(2026, 2, 1, 12), 7);
    expect(rows.map((row) => row.key)).toEqual([
      "2026-02-23", "2026-02-24", "2026-02-25", "2026-02-26",
      "2026-02-27", "2026-02-28", "2026-03-01",
    ]);
  });

  it("includes leap day and crosses the year edge", () => {
    const leap = buildActivityRows([], unfiltered, new Date(2024, 2, 1, 12), 7);
    expect(leap.map((row) => row.key)).toContain("2024-02-29");
    expect(leap[0]?.key).toBe("2024-02-24");
    const year = buildActivityRows([], unfiltered, new Date(2026, 0, 2, 12), 7);
    expect(year.map((row) => row.key)).toEqual([
      "2025-12-27", "2025-12-28", "2025-12-29", "2025-12-30",
      "2025-12-31", "2026-01-01", "2026-01-02",
    ]);
  });

  it("keeps one row per local day across DST transitions (America/New_York)", () => {
    const previous = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      // Spring forward 8 Mar 2026 (23-hour day), fall back 1 Nov 2026 (25-hour).
      const spring = buildActivityRows([], unfiltered, new Date(2026, 2, 10, 12), 7);
      expect(spring.map((row) => row.key)).toEqual([
        "2026-03-04", "2026-03-05", "2026-03-06", "2026-03-07",
        "2026-03-08", "2026-03-09", "2026-03-10",
      ]);
      const fall = buildActivityRows([], unfiltered, new Date(2026, 10, 3, 12), 7);
      expect(fall.map((row) => row.key)).toEqual([
        "2026-10-28", "2026-10-29", "2026-10-30", "2026-10-31",
        "2026-11-01", "2026-11-02", "2026-11-03",
      ]);
      for (const rows of [spring, fall]) {
        expect(new Set(rows.map((row) => row.key)).size).toBe(7);
        for (const row of rows) expect(row.date.getHours()).toBe(0);
      }
      // The transition really happened in this zone: offsets differ
      // across each boundary, so the day lengths were not 24 hours.
      expect(spring[3]!.date.getTimezoneOffset()).not.toBe(spring[5]!.date.getTimezoneOffset());
      expect(fall[3]!.date.getTimezoneOffset()).not.toBe(fall[5]!.date.getTimezoneOffset());
      expect(resolveActivityRange(7, new Date(2026, 2, 10, 12)).days).toBe(7);
      expect(resolveActivityRange(30, new Date(2026, 10, 3, 12)).days).toBe(30);
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });
});

describe("custom ranges", () => {
  const now = new Date(2026, 8, 18, 12);

  it("builds exactly the picked inclusive range, even ending before today", () => {
    const days = [bucket("2026-09-01", 5), bucket("2026-09-03", 7), bucket("2026-09-18", 100)];
    const rows = buildActivityRows(days, unfiltered, now, { startKey: "2026-09-01", endKey: "2026-09-03" });
    expect(rows.map((row) => [row.key, row.tokens])).toEqual([
      ["2026-09-01", 5], ["2026-09-02", 0], ["2026-09-03", 7],
    ]);
    // Today is outside this range: stats must not relabel the last day.
    expect(activityStats(rows, now).today).toBe(0);
    expect(activityStats(rows, now).total).toBe(12);
  });

  it("supports a single-day range", () => {
    const rows = buildActivityRows([bucket("2026-09-18", 42)], unfiltered, now, {
      startKey: "2026-09-18", endKey: "2026-09-18",
    });
    expect(rows).toHaveLength(1);
    expect(activityStats(rows, now)).toMatchObject({ total: 42, today: 42, dailyAvg: 42 });
  });

  it("normalises reversed, future, over-long and invalid custom ranges", () => {
    expect(resolveActivityRange({ startKey: "2026-09-10", endKey: "2026-09-01" }, now))
      .toMatchObject({ startKey: "2026-09-01", endKey: "2026-09-10", days: 10 });
    expect(resolveActivityRange({ startKey: "2026-09-01", endKey: "2027-01-01" }, now))
      .toMatchObject({ startKey: "2026-09-01", endKey: "2026-09-18" });
    const overLong = resolveActivityRange({ startKey: "2020-01-01", endKey: "2026-09-18" }, now);
    expect(overLong).toMatchObject({ startKey: "2025-09-19", endKey: "2026-09-18", days: 365 });
    // Unparseable / impossible dates fall back instead of rolling over.
    expect(parseActivityDayKey("2026-02-30")).toBeNull();
    expect(parseActivityDayKey("18/09/2026")).toBeNull();
    expect(parseActivityDayKey("2026-09-18")?.getDate()).toBe(18);
    const fallback = resolveActivityRange({ startKey: "2026-02-30", endKey: "nope" }, now);
    expect(fallback).toMatchObject({ startKey: "2026-08-20", endKey: "2026-09-18", days: 30 });
  });
});

describe("chart / table / CSV parity", () => {
  const now = new Date(2026, 8, 18, 12);
  const days = [
    bucket("2025-09-18", 999), // just outside the 365-day window
    bucket("2026-08-20", 30),
    bucket("2026-09-12", 70),
    bucket("2026-09-18", 5),
  ];

  it.each([7, 30, 365] as const)("range %s: CSV, chart bars and stats describe the same rows", (preset) => {
    const rows = buildActivityRows(days, unfiltered, now, preset);
    const stats = activityStats(rows, now);

    // Chart: one bar slot per row, peak bar full height.
    const layout = activityBarLayout(rows, 600, 128, 2);
    expect(layout.bars).toHaveLength(rows.length);
    expect(Math.max(...layout.bars.map((bar) => bar.normalized))).toBe(1);

    // CSV (activity): header + one line per row, same dates and tokens.
    const csvLines = activityCsv(rows, "activity").split("\r\n");
    expect(csvLines).toHaveLength(rows.length + 1);
    expect(csvLines[0]).toBe("Date,Tokens,Input,Output,Turns,Cost USD,Cost estimated");
    rows.forEach((row, index) => {
      const cells = csvLines[index + 1]!.split(",");
      expect(cells[0]).toBe(row.key);
      expect(Number(cells[1])).toBe(row.tokens);
      expect(Number(cells[2])).toBe(Math.round(row.input));
      expect(Number(cells[3])).toBe(Math.round(row.output));
      expect(Number(cells[4])).toBe(row.turns);
    });
    const csvTotal = csvLines.slice(1).reduce((sum, line) => sum + Number(line.split(",")[1]), 0);
    expect(csvTotal).toBe(stats.total);

    // CSV (burn): cumulative column ends at the same total the chart shows.
    const burnLines = activityCsv(rows, "burn").split("\r\n");
    expect(burnLines[0]).toContain("Cumulative");
    expect(Number(burnLines[burnLines.length - 1]!.split(",")[2])).toBe(stats.total);
    let running = 0;
    rows.forEach((row, index) => {
      running += row.tokens;
      expect(Number(burnLines[index + 1]!.split(",")[2])).toBe(running);
    });
  });

  it("renders the range control with 365D selected by default", () => {
    const markup = renderToStaticMarkup(
      createElement(TokenActivityDashboard, { previewDays: days }),
    ).replace(/<!--.*?-->/g, "");
    expect(markup).toContain('aria-label="Date range"');
    for (const preset of [7, 30, 365]) {
      expect(markup).toContain(`aria-label="Last ${preset} days"`);
      expect(markup).toContain(`>${preset}D</button>`);
    }
    expect(markup).toContain(">Custom</button>");
    expect(markup).toMatch(/aria-pressed="true" aria-label="Last 365 days"/);
    expect(markup).toContain("365 day telemetry");
    // Custom inputs stay hidden until Custom is picked.
    expect(markup).not.toContain('type="date"');
  });
});
