/**
 * "Show failures only" in an expanded activity group: the failed rows
 * stay in their original order with their identity, All brings the
 * intervening notes back in theirs, a Market tool's expected "no" is
 * not a failure, short groups are unchanged, and a live update that
 * leaves no failures falls back to All. Synthetic data only; the toggle
 * flips a filter and never reruns a tool.
 */
import { describe, expect, it, vi } from "vitest";

import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { ToolItem } from "../sessionProjection.js";
import type { TimelineStep } from "../timeline.js";
import {
  ActivityGroup,
  FailuresOnlyToggle,
  failuresToggleVisible,
  visibleActivityEntries,
  type ActivityEntry,
} from "./ActivityGroup.js";
import { WorkFold, WorkGroup, visibleTimelineSteps } from "./TimelineWork.js";

function tool(
  id: string,
  toolName: string,
  outcome: "ok" | "failed" | "expected-no" = "ok",
): ToolItem {
  return {
    kind: "tool",
    id,
    requestId: `request-${id}`,
    toolName,
    input: { command: `run ${id}` },
    state: "done",
    settled: true,
    ...(outcome === "failed"
      ? { isError: true, output: "exit 1" }
      : outcome === "expected-no"
        ? {
            isError: true,
            output: JSON.stringify({
              ok: false,
              message: "The user declined this request. Nothing was spent.",
            }),
          }
        : { output: "done" }),
  } as ToolItem;
}

function note(id: string, text: string): ActivityEntry {
  return { kind: "note", id, text };
}

function entryIds(entries: readonly ActivityEntry[]): string[] {
  return entries.map((entry) =>
    entry.kind === "tool" ? entry.item.id : entry.id,
  );
}

/** Twelve entries, mixed outcomes, notes between the steps. */
function mixedGroup(): ActivityEntry[] {
  return [
    { kind: "tool", item: tool("t-101", "Bash", "failed") },
    note("n-201", "Retrying with verbose logging"),
    { kind: "tool", item: tool("t-102", "Read") },
    { kind: "tool", item: tool("t-103", "mcp__agenc-market__market_work", "expected-no") },
    note("n-202", "Logged the expected answer for comparison"),
    { kind: "tool", item: tool("t-104", "Bash", "failed") },
    { kind: "tool", item: tool("t-105", "Bash") },
    note("n-203", "Build artifacts cached"),
    { kind: "tool", item: tool("t-106", "Bash") },
    { kind: "tool", item: tool("t-107", "WebFetch") },
    note("n-204", "Snapshot matches the expected header"),
    { kind: "tool", item: tool("t-108", "Bash") },
  ];
}

describe("Show failures only in a long activity group", () => {
  it("keeps failed rows in original order and identity, hiding notes and answered steps", () => {
    const entries = mixedGroup();
    const visible = visibleActivityEntries(entries, true);
    expect(entryIds(visible)).toEqual(["t-101", "t-104"]);
    // The very same rows, not copies: controls and identity ride along.
    expect(visible[0]).toBe(entries[0]);
    expect(visible[1]).toBe(entries[5]);
  });

  it("restoring All brings back intervening notes in their original order", () => {
    const entries = mixedGroup();
    expect(visibleActivityEntries(entries, false)).toBe(entries);
    expect(entryIds(visibleActivityEntries(entries, false))).toEqual([
      "t-101", "n-201", "t-102", "t-103", "n-202", "t-104",
      "t-105", "n-203", "t-106", "t-107", "n-204", "t-108",
    ]);
  });

  it("does not count a Market tool's expected no as a failure", () => {
    const entries: ActivityEntry[] = [
      { kind: "tool", item: tool("t-201", "market_work", "expected-no") },
      note("n-301", "Expected answer observed"),
      { kind: "tool", item: tool("t-202", "Bash") },
      { kind: "tool", item: tool("t-203", "Bash", "failed") },
      { kind: "tool", item: tool("t-204", "Bash") },
      note("n-302", "Exit code recorded"),
      { kind: "tool", item: tool("t-205", "market_post", "expected-no") },
    ];
    expect(entryIds(visibleActivityEntries(entries, true))).toEqual(["t-203"]);
  });

  it("recovers to All when a live update leaves no failed steps, then offers the toggle again", () => {
    const before: ActivityEntry[] = [
      { kind: "tool", item: tool("t-301", "Bash", "failed") },
      note("n-401", "One failing assertion"),
      { kind: "tool", item: tool("t-302", "Read") },
      { kind: "tool", item: tool("t-303", "Bash") },
      { kind: "tool", item: tool("t-304", "Bash") },
    ];
    expect(entryIds(visibleActivityEntries(before, true))).toEqual(["t-301"]);
    expect(failuresToggleVisible(4, 1)).toBe(true);

    // The failed step's result lands as a success: no failures remain,
    // so the toggle goes away and every row is back, notes in order.
    const recovered = before.map((entry) =>
      entry.kind === "tool" && entry.item.id === "t-301"
        ? { kind: "tool" as const, item: tool("t-301", "Bash") }
        : entry,
    );
    const recoveredFailed = recovered.filter(
      (entry) => entry.kind === "tool" && entry.item.isError === true,
    ).length;
    expect(recoveredFailed).toBe(0);
    expect(failuresToggleVisible(4, recoveredFailed)).toBe(false);
    expect(entryIds(visibleActivityEntries(recovered, false))).toEqual([
      "t-301", "n-401", "t-302", "t-303", "t-304",
    ]);

    // A later failure makes the toggle available again.
    expect(failuresToggleVisible(4, 1)).toBe(true);
  });

  it("filters two separate groups independently", () => {
    const one = mixedGroup();
    const two: ActivityEntry[] = [
      { kind: "tool", item: tool("t-501", "Read") },
      note("n-601", "Docs loaded"),
      { kind: "tool", item: tool("t-502", "Read") },
      { kind: "tool", item: tool("t-503", "Bash") },
      { kind: "tool", item: tool("t-504", "Bash") },
    ];
    expect(entryIds(visibleActivityEntries(one, true))).toEqual(["t-101", "t-104"]);
    // The other group has no failures: no toggle, and All is itself.
    expect(failuresToggleVisible(4, 0)).toBe(false);
    expect(visibleActivityEntries(two, false)).toBe(two);
    expect(entryIds(two)).toEqual(["t-501", "n-601", "t-502", "t-503", "t-504"]);
  });

  it("keeps short groups unchanged: two or fewer tools never offer the toggle", () => {
    expect(failuresToggleVisible(2, 1)).toBe(false);
    expect(failuresToggleVisible(1, 1)).toBe(false);
    expect(failuresToggleVisible(3, 1)).toBe(true);
    expect(failuresToggleVisible(12, 0)).toBe(false);

    const html = renderToStaticMarkup(
      createElement(ActivityGroup, {
        entries: [
          { kind: "tool", item: tool("t-601", "Bash", "failed") },
          note("n-701", "Smoke test failed on cold start"),
          { kind: "tool", item: tool("t-602", "Read") },
        ] as ActivityEntry[],
      }),
    );
    expect(html).not.toContain("Show failures only");
    expect(html).not.toContain("ag-fold-head");
    expect(html).toContain("ag-step");
  });

  it("preserves the full group count and collapsed live status", () => {
    const html = renderToStaticMarkup(
      createElement(ActivityGroup, {
        entries: mixedGroup(),
        liveNote: "Running the last check",
      }),
    );
    // Collapsed: the original summary (all eight tools) and fail count,
    // the live status line, and no toggle until the group is expanded.
    expect(html).toContain("8 steps");
    expect(html).toContain("2 failed");
    expect(html).toContain("Running the last check");
    expect(html).not.toContain("Show failures only");
    expect(html).toContain('aria-expanded="false"');
  });

  it("the toggle is two native keyboard buttons that only flip the filter", () => {
    const onChange = vi.fn();
    const toggle = FailuresOnlyToggle({ failuresOnly: false, onChange }) as ReactElement<{
      children: ReactElement<{ onClick: () => void }>[];
    }>;
    const [all, failures] = toggle.props.children;
    // Pressing them reports the choice and nothing else: no tool runner
    // is in reach of this component, so nothing can be rerun.
    failures!.props.onClick();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(true);
    all!.props.onClick();
    expect(onChange).toHaveBeenLastCalledWith(false);

    const html = renderToStaticMarkup(
      createElement(FailuresOnlyToggle, { failuresOnly: true, onChange }),
    );
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Activity steps"');
    // Native buttons: Tab reaches them, Enter and Space press them.
    expect(html.match(/<button type="button"/g)).toHaveLength(2);
    expect(html).not.toContain("tabindex");
    expect(html).toContain('aria-pressed="false">All</button>');
    expect(html).toContain('aria-pressed="true">Show failures only</button>');
  });
});

describe("Show failures only in the timeline fold and live group", () => {
  function steps(): TimelineStep[] {
    return [
      { kind: "tool", id: "s-1", item: tool("t-701", "Bash", "failed") },
      { kind: "note", id: "s-2", text: "One failing assertion" },
      { kind: "tool", id: "s-3", item: tool("t-702", "Read") },
      { kind: "tool", id: "s-4", item: tool("t-703", "market_work", "expected-no") },
      { kind: "tool", id: "s-5", item: tool("t-704", "Bash", "failed") },
      { kind: "tool", id: "s-6", item: tool("t-705", "Bash") },
    ];
  }

  it("keeps failed steps in order and restores notes under All", () => {
    const all = steps();
    expect(visibleTimelineSteps(all, true).map((step) => step.id)).toEqual(["s-1", "s-5"]);
    expect(visibleTimelineSteps(all, false)).toBe(all);
    expect(visibleTimelineSteps(all, false).map((step) => step.id)).toEqual([
      "s-1", "s-2", "s-3", "s-4", "s-5", "s-6",
    ]);
  });

  it("collapsed fold and group keep their original summary and fail count", () => {
    const verbOf = () => "working";
    const formatDuration = (ms: number) => `${Math.round(ms / 1000)}s`;
    const foldHtml = renderToStaticMarkup(
      createElement(WorkFold, {
        fold: { kind: "fold", id: "fold-1", durationMs: 72_000, steps: steps() },
        formatDuration,
        verbOf,
      }),
    );
    expect(foldHtml).toContain("2 failed");
    expect(foldHtml).toContain('aria-expanded="false"');
    expect(foldHtml).not.toContain("Show failures only");

    const groupHtml = renderToStaticMarkup(
      createElement(WorkGroup, {
        group: { kind: "group", id: "group-1", live: true, steps: steps() },
        formatDuration,
        verbOf,
      }),
    );
    expect(groupHtml).toContain("2 failed");
    expect(groupHtml).toContain('aria-expanded="false"');
    expect(groupHtml).not.toContain("Show failures only");
  });
});
