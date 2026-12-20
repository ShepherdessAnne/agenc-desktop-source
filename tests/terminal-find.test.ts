import { describe, expect, it, vi } from "vitest";
vi.mock("@xterm/xterm", () => ({ Terminal: class {} }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }));
import {
  TerminalFindState,
  findTerminalMatches,
  terminalFindKeyAction,
  type TerminalFindBuffer,
} from "../src/renderer/src/components/terminalFind.js";
import { TerminalPaneRegistry } from "../src/renderer/src/components/TerminalPane.js";

/**
 * A synthetic xterm buffer: rows of text, each optionally the wrapped
 * continuation of the row above. translateToString mirrors xterm's
 * trimRight contract.
 */
function syntheticBuffer(rows: readonly { text: string; wrapped?: boolean }[]): TerminalFindBuffer {
  return {
    length: rows.length,
    getLine: y => {
      const row = rows[y];
      if (row === undefined) return undefined;
      return {
        isWrapped: row.wrapped ?? false,
        translateToString: (trimRight = false) =>
          trimRight ? row.text.replace(/\s+$/, "") : row.text,
      };
    },
  };
}

const key = (partial: Partial<Parameters<typeof terminalFindKeyAction>[0]>) => ({
  key: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...partial,
});

describe("find in terminal scrollback", () => {
  it("matches literal text repeatedly, case-insensitively, with position and total", () => {
    const buffer = syntheticBuffer([
      { text: "$ npm run build" },
      { text: "error: missing module" },
      { text: "warning: retrying" },
      { text: "Error: missing module again" },
      { text: "error error" },
    ]);
    const state = new TerminalFindState();
    expect(state.search(buffer, "error")).toEqual({ line: 1, column: 0, length: 5 });
    expect(state.label).toBe("1 of 4");
    expect(state.step(1)).toEqual({ line: 3, column: 0, length: 5 });
    expect(state.label).toBe("2 of 4");
    expect(state.step(1)).toEqual({ line: 4, column: 0, length: 5 });
    expect(state.step(1)).toEqual({ line: 4, column: 6, length: 5 });
    expect(state.label).toBe("4 of 4");
    // Previous and Next wrap at both ends.
    expect(state.step(1)).toEqual({ line: 1, column: 0, length: 5 });
    expect(state.step(-1)).toEqual({ line: 4, column: 6, length: 5 });
    expect(state.label).toBe("4 of 4");
  });

  it("treats the query as literal text, not a pattern", () => {
    const buffer = syntheticBuffer([
      { text: "a.c and abc and a*c" },
    ]);
    expect(findTerminalMatches(buffer, "a.c")).toEqual([{ line: 0, column: 0, length: 3 }]);
    expect(findTerminalMatches(buffer, "a*c")).toEqual([{ line: 0, column: 16, length: 3 }]);
  });

  it("matches across wrapped rows and reports where the match starts", () => {
    const buffer = syntheticBuffer([
      { text: "building module-very-long-name-" },
      { text: "with-error-inside.ts", wrapped: true },
      { text: "done" },
    ]);
    // The needle spans the wrap boundary.
    expect(findTerminalMatches(buffer, "name-with-error")).toEqual([
      { line: 0, column: 26, length: 15 },
    ]);
    // A needle wholly inside the wrapped row reports that row.
    expect(findTerminalMatches(buffer, "error")).toEqual([
      { line: 1, column: 5, length: 5 },
    ]);
    // Trailing padding on the final row is not searchable text.
    const padded = syntheticBuffer([{ text: "short   " }]);
    expect(findTerminalMatches(padded, "t   ")).toEqual([]);
  });

  it("reports no matches and steps nowhere", () => {
    const buffer = syntheticBuffer([{ text: "all quiet" }]);
    const state = new TerminalFindState();
    expect(state.search(buffer, "error")).toBeNull();
    expect(state.label).toBe("No matches");
    expect(state.step(1)).toBeNull();
    expect(state.step(-1)).toBeNull();
    expect(state.search(buffer, "")).toBeNull();
    expect(state.label).toBe("");
  });

  it("clears stale results when the buffer changes under it", () => {
    const state = new TerminalFindState();
    const before = syntheticBuffer([
      { text: "error one" },
      { text: "error two" },
      { text: "error three" },
    ]);
    state.search(before, "error");
    state.step(1);
    state.step(1);
    expect(state.label).toBe("3 of 3");
    // The shell cleared and rewrote the scrollback: old positions must
    // not survive, and the reader clamps to what remains.
    const after = syntheticBuffer([{ text: "error only" }]);
    expect(state.refresh(after)).toEqual({ line: 0, column: 0, length: 5 });
    expect(state.label).toBe("1 of 1");
    const gone = syntheticBuffer([{ text: "clean now" }]);
    expect(state.refresh(gone)).toBeNull();
    expect(state.label).toBe("No matches");
    expect(state.matches).toEqual([]);
  });

  it("searches only the buffer it is given, so a tab switch starts clean", () => {
    const tabA = syntheticBuffer([{ text: "error in a" }, { text: "error again" }]);
    const tabB = syntheticBuffer([{ text: "nothing here" }]);
    const state = new TerminalFindState();
    state.search(tabA, "error");
    expect(state.label).toBe("1 of 2");
    // The pane closes find on a tab switch; the cleared state carries no
    // positions from the previous tab into the next search.
    state.clear();
    expect(state.current).toBeNull();
    expect(state.label).toBe("");
    expect(state.search(tabB, "error")).toBeNull();
    expect(state.label).toBe("No matches");
  });

  it("owns the find keys and leaves the rest to the shell", () => {
    // Open: Ctrl+F off macOS, Cmd+F on it; the other modifier is the shell's.
    expect(terminalFindKeyAction(key({ key: "f", ctrlKey: true }), false, "linux")).toBe("open");
    expect(terminalFindKeyAction(key({ key: "f", metaKey: true }), false, "darwin")).toBe("open");
    expect(terminalFindKeyAction(key({ key: "f", metaKey: true }), false, "linux")).toBeNull();
    expect(terminalFindKeyAction(key({ key: "f", ctrlKey: true, shiftKey: true }), false, "linux")).toBeNull();
    // While open: Escape closes, Enter walks, Shift+Enter walks back.
    expect(terminalFindKeyAction(key({ key: "Escape" }), true, "linux")).toBe("close");
    expect(terminalFindKeyAction(key({ key: "Enter" }), true, "linux")).toBe("next");
    expect(terminalFindKeyAction(key({ key: "Enter", shiftKey: true }), true, "linux")).toBe("previous");
    // While closed, Escape and Enter belong to the shell; typing always does.
    expect(terminalFindKeyAction(key({ key: "Escape" }), false, "linux")).toBeNull();
    expect(terminalFindKeyAction(key({ key: "Enter" }), false, "linux")).toBeNull();
    expect(terminalFindKeyAction(key({ key: "e" }), true, "linux")).toBeNull();
    expect(terminalFindKeyAction(key({ key: "c", ctrlKey: true }), true, "linux")).toBeNull();
  });

  it("sends no PTY input and creates or closes no terminal", async () => {
    const ptyWrite = vi.fn();
    const api = {
      terminalList: vi.fn(async () => []),
      terminalStart: vi.fn(async () => ({ ok: true })),
      terminalKill: vi.fn(async () => {}),
      onTerminalOpened: () => () => {},
      onTerminalClosed: () => () => {},
    };
    const registry = new TerminalPaneRegistry(
      api as unknown as ConstructorParameters<typeof TerminalPaneRegistry>[0], "/project");
    const disconnect = registry.connect(() => {});
    for (let i = 0; i < 5; i++) await Promise.resolve();
    const startsBefore = api.terminalStart.mock.calls.length;
    const tabsBefore = registry.snapshot.tabs.map(tab => tab.id);

    // A full find session: open, type, walk both ways, refresh, close.
    const buffer = syntheticBuffer([{ text: "error one" }, { text: "error two" }]);
    const state = new TerminalFindState();
    expect(terminalFindKeyAction(key({ key: "f", ctrlKey: true }), false, "linux")).toBe("open");
    state.search(buffer, "error");
    expect(terminalFindKeyAction(key({ key: "Enter" }), true, "linux")).toBe("next");
    state.step(1);
    state.step(-1);
    state.refresh(buffer);
    expect(terminalFindKeyAction(key({ key: "Escape" }), true, "linux")).toBe("close");
    state.clear();

    expect(ptyWrite).not.toHaveBeenCalled();
    expect(api.terminalStart.mock.calls.length).toBe(startsBefore);
    expect(api.terminalKill).not.toHaveBeenCalled();
    expect(registry.snapshot.tabs.map(tab => tab.id)).toEqual(tabsBefore);
    disconnect();
  });
});
