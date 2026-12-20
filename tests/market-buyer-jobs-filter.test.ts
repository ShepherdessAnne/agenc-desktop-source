import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { JobView } from "../src/vendor/agenc-wallet/types.js";
import { buyerJobMatches, MarketJobs } from "../src/renderer/src/components/market/MarketJobs.js";
import { deliveredJob } from "./helpers/market-read-counter.js";
import { installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

/**
 * The buyer job list's local search and status filter: title or task address,
 * case-insensitively, combined with status, over the jobs already loaded.
 * Rows are hidden rather than unmounted, so an open delivery and its review
 * state survive filtering, and Clear restores the original order.
 */

const job = (over: Partial<JobView>): JobView => ({
  ...deliveredJob(),
  status: "working",
  statusText: "Working.",
  result: null,
  canApprove: false,
  canRefund: false,
  autoApproveAt: null,
  ...over,
});

describe("buyerJobMatches", () => {
  const repeated = [
    job({ id: "a", title: "Sea Haiku", task: "AlphaTask111", status: "paid" }),
    job({ id: "b", title: "sea haiku", task: "BetaTask222", status: "delivered" }),
    job({ id: "c", title: "Garden notes", task: null, status: "working" }),
  ];

  it("matches repeated titles case-insensitively, and status narrows them", () => {
    expect(repeated.filter((row) => buyerJobMatches(row, "SEA HAIKU", "all")).map((row) => row.id)).toEqual(["a", "b"]);
    expect(repeated.filter((row) => buyerJobMatches(row, "sea haiku", "paid")).map((row) => row.id)).toEqual(["a"]);
    expect(repeated.filter((row) => buyerJobMatches(row, "sea haiku", "delivered")).map((row) => row.id)).toEqual(["b"]);
  });

  it("matches a task address case-insensitively, in part", () => {
    expect(repeated.filter((row) => buyerJobMatches(row, "betatask", "all")).map((row) => row.id)).toEqual(["b"]);
    expect(repeated.filter((row) => buyerJobMatches(row, "ALPHATASK111", "delivered"))).toEqual([]);
  });

  it("a missing task address still matches by title and never by address", () => {
    expect(buyerJobMatches(repeated[2]!, "garden", "all")).toBe(true);
    expect(buyerJobMatches(repeated[2]!, "task", "all")).toBe(false);
    expect(buyerJobMatches(repeated[2]!, "", "working")).toBe(true);
    expect(buyerJobMatches(repeated[2]!, "  ", "paid")).toBe(false);
  });

  it("an empty search with all statuses matches everything, in order", () => {
    expect(repeated.filter((row) => buyerJobMatches(row, "", "all"))).toEqual(repeated);
  });
});

let dom: MiniDom;
const roots: (() => void)[] = [];

beforeEach(() => {
  vi.resetModules();
  dom = installMiniDom();
  Object.assign(dom.window, { setInterval, clearInterval });
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
  dom.window.agenc = {
    windowVisible: () => true,
    marketCall: async (method: string) => method === "jobs.reviewRecord"
      ? { ok: true, result: { quote: null, termsAvailable: false, entries: [], historyAvailable: true } }
      : { ok: true, result: {} },
  };
});

afterEach(async () => {
  await act(async () => roots.splice(0).forEach((stop) => stop()));
  vi.unstubAllGlobals();
});

async function mount(buying: JobView[]) {
  const { createRoot } = await import("react-dom/client");
  const box = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(box as unknown as Element);
  roots.push(() => root.unmount());
  let current = buying;
  dom.window.agenc.marketCall = async (method: string, params: { jobId?: string }) => method === "jobs.reviewRecord"
    ? { ok: true, result: { quote: null, termsAvailable: false, entries: [], historyAvailable: true } }
    : method === "jobs.get"
      ? { ok: true, result: { job: current.find((row) => row.id === params.jobId) } }
      : { ok: true, result: {} };
  const draw = (jobs: JobView[]) => { current = jobs; return act(async () => root.render(createElement(MarketJobs, {
    data: { overview: { agents: [] }, buying: jobs, working: [] } as never,
    role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
  }))); };
  await draw(buying);
  const rows = () => box.querySelectorAll(".market-job");
  const visibleTitles = () => rows().filter((row) => !row.hasAttribute("hidden"))
    .map((row) => row.querySelector("strong")?.textContent);
  const search = () => box.querySelectorAll("input").find((node) => node.getAttribute("aria-label") === "Search jobs you paid for")!;
  const type = (text: string) => act(async () => {
    search().value = text;
    search().dispatchEvent(new MiniEvent("input"));
  });
  const pickStatus = (status: string) => act(async () => {
    const select = box.querySelector("select")!;
    select.value = status;
    select.dispatchEvent(new MiniEvent("change"));
  });
  const button = (label: string) => box.querySelectorAll("button").find((node) => node.textContent.trim() === label)!;
  const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });
  return { box, draw, rows, visibleTitles, search, type, pickStatus, button, click };
}

const threeJobs = (): JobView[] => [
  job({ id: "a", title: "Sea haiku", task: "AlphaTask111", status: "paid", price: { lamports: "5000000", usdCents: 50 } }),
  job({ id: "b", title: "Sea haiku", task: "BetaTask222", status: "working", price: { lamports: "7000000", usdCents: 70 } }),
  job({ id: "c", title: "Garden notes", task: null, status: "working", price: { lamports: "9000000", usdCents: 90 } }),
];

describe("the buyer list filter", () => {
  it("states its loaded-jobs scope and combines search with status", async () => {
    const f = await mount(threeJobs());
    expect(f.box.textContent).toContain("Searches only the 3 jobs already loaded here, by title or task address.");
    expect(f.visibleTitles()).toEqual(["Sea haiku", "Sea haiku", "Garden notes"]);

    await f.type("SEA HAIKU");
    expect(f.visibleTitles()).toEqual(["Sea haiku", "Sea haiku"]);
    expect(f.box.textContent).toContain("Showing 2 of 3 loaded jobs.");

    await f.pickStatus("paid");
    expect(f.visibleTitles()).toEqual(["Sea haiku"]);
    expect(f.rows()[0]!.textContent).toContain("$0.50");
    expect(f.rows()[1]!.hasAttribute("hidden")).toBe(true);

    await f.type("betatask");
    expect(f.visibleTitles()).toEqual([]);
    expect(f.box.textContent).toContain("No loaded job matches that search and status.");

    await f.click(f.button("Clear the search and status"));
    expect(f.visibleTitles()).toEqual(["Sea haiku", "Sea haiku", "Garden notes"]);
    expect(f.search().value).toBe("");
    expect(f.box.textContent).toContain("Searches only the 3 jobs already loaded here");
  });

  it("Clear restores the original order, prices and actions", async () => {
    const f = await mount(threeJobs());
    const before = f.rows().map((row) => row.textContent);
    await f.type("garden");
    expect(f.visibleTitles()).toEqual(["Garden notes"]);
    await f.click(f.button("Clear"));
    expect(f.visibleTitles()).toEqual(["Sea haiku", "Sea haiku", "Garden notes"]);
    expect(f.rows().map((row) => row.textContent)).toEqual(before);
    expect(f.button("Clear").hasAttribute("disabled")).toBe(true);
  });

  it("filtering does not close an open delivery or reset its review state", async () => {
    const delivered = job({
      id: "d", title: "Delivered haiku", task: "DeltaTask444", status: "delivered",
      result: { text: "Three short points.", uri: null, hash: "958ae81c", verified: true, files: [] },
      canApprove: true, canAskChanges: true, canRefund: true,
    });
    const f = await mount([delivered, ...threeJobs()]);
    // A delivery opens by itself; open a second row by hand too.
    const rowButton = (index: number) => f.rows()[index]!.querySelector(".market-job-row")!;
    expect(rowButton(0).getAttribute("aria-expanded")).toBe("true");
    await f.click(rowButton(2));
    expect(rowButton(2).getAttribute("aria-expanded")).toBe("true");
    const actionsBefore = f.rows()[0]!.querySelectorAll("button").map((node) => node.textContent.trim());

    await f.type("garden");
    expect(f.visibleTitles()).toEqual(["Garden notes"]);
    // Hidden, not unmounted: the delivery is still open with its actions.
    expect(f.rows()[0]!.hasAttribute("hidden")).toBe(true);
    expect(rowButton(0).getAttribute("aria-expanded")).toBe("true");
    expect(f.rows()[0]!.textContent).toContain("Three short points.");
    expect(f.rows()[0]!.querySelectorAll("button").map((node) => node.textContent.trim())).toEqual(actionsBefore);

    await f.click(f.button("Clear"));
    expect(rowButton(0).getAttribute("aria-expanded")).toBe("true");
    expect(rowButton(2).getAttribute("aria-expanded")).toBe("true");
  });

  it("a job moving from delivered to paid while filtered follows the status, still open", async () => {
    const delivered = job({
      id: "d", title: "Delivered haiku", task: "DeltaTask444", status: "delivered",
      result: { text: "Three short points.", uri: null, hash: "958ae81c", verified: true, files: [] },
      canApprove: true, canRefund: true,
    });
    const f = await mount([delivered, ...threeJobs()]);
    await f.pickStatus("delivered");
    expect(f.visibleTitles()).toEqual(["Delivered haiku"]);

    // Submitted, then paid, while the delivered filter is on.
    await f.draw([{ ...delivered, status: "paid", canApprove: false, canRefund: false }, ...threeJobs()]);
    expect(f.visibleTitles()).toEqual([]);
    expect(f.rows()[0]!.querySelector(".market-job-row")!.getAttribute("aria-expanded")).toBe("true");

    await f.pickStatus("paid");
    expect(f.visibleTitles()).toEqual(["Delivered haiku", "Sea haiku"]);
    expect(f.rows()[0]!.querySelector(".market-job-row")!.getAttribute("aria-expanded")).toBe("true");
    expect(f.rows()[0]!.textContent).toContain("Three short points.");
  });
});
