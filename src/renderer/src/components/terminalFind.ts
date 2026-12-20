/**
 * Find in the active terminal's scrollback.
 *
 * Pure search over the xterm buffer the view already holds: no PTY input,
 * no terminal creation or closure, and the buffered text is never touched.
 * A match is a buffer line, a column on that line, and a length in cells;
 * the view brings it into sight with scrollToLine + select.
 */

/** The slice of an xterm buffer line the search reads. */
export interface TerminalFindLine {
  readonly isWrapped: boolean;
  translateToString(trimRight?: boolean): string;
}

/** The slice of an xterm buffer the search reads. */
export interface TerminalFindBuffer {
  readonly length: number;
  getLine(y: number): TerminalFindLine | undefined;
}

export interface TerminalFindMatch {
  readonly line: number;
  readonly column: number;
  readonly length: number;
}

/**
 * Literal, case-insensitive matches in one buffer. Wrapped rows are joined
 * back into their logical line first, so text split by the terminal width
 * still matches, and the hit is reported at the row and column where it
 * starts. Overlapping hits are reported once, left to right.
 */
export function findTerminalMatches(
  buffer: TerminalFindBuffer,
  query: string,
): TerminalFindMatch[] {
  const matches: TerminalFindMatch[] = [];
  if (query.length === 0) return matches;
  const needle = query.toLowerCase();
  let y = 0;
  while (y < buffer.length) {
    // One logical line: a row plus every wrapped row that continues it.
    const rows: { y: number; text: string }[] = [];
    let row = buffer.getLine(y);
    if (row === undefined) { y += 1; continue; }
    rows.push({ y, text: row.translateToString(false) });
    while (y + 1 < buffer.length) {
      const next = buffer.getLine(y + 1);
      if (next === undefined || !next.isWrapped) break;
      y += 1;
      rows.push({ y, text: next.translateToString(false) });
    }
    y += 1;
    // Only the last row may be trimmed; a wrapped row's trailing cells are
    // part of the line the shell printed.
    const last = rows[rows.length - 1]!;
    last.text = buffer.getLine(last.y)?.translateToString(true) ?? last.text;
    const joined = rows.map(entry => entry.text).join("");
    const haystack = joined.toLowerCase();
    let from = 0;
    for (;;) {
      const at = haystack.indexOf(needle, from);
      if (at === -1) break;
      let offset = at;
      for (const entry of rows) {
        if (offset < entry.text.length || entry === last) {
          matches.push({ line: entry.y, column: offset, length: query.length });
          break;
        }
        offset -= entry.text.length;
      }
      from = at + Math.max(1, query.length);
    }
  }
  return matches;
}

/**
 * The find bar's state for one terminal tab. Re-searching after the buffer
 * changes replaces the match list wholesale, so a position on screen never
 * points at text that has scrolled away or been rewritten.
 */
export class TerminalFindState {
  #query = "";
  #matches: readonly TerminalFindMatch[] = [];
  #index = 0;

  get query(): string { return this.#query; }
  get matches(): readonly TerminalFindMatch[] { return this.#matches; }
  get index(): number { return this.#index; }
  get current(): TerminalFindMatch | null {
    return this.#matches[this.#index] ?? null;
  }
  /** "3 of 12", "No matches", or "" before anything is typed. */
  get label(): string {
    if (this.#query.length === 0) return "";
    return this.#matches.length === 0
      ? "No matches"
      : `${this.#index + 1} of ${this.#matches.length}`;
  }

  /** A new query starts at the first match. */
  search(buffer: TerminalFindBuffer, query: string): TerminalFindMatch | null {
    this.#query = query;
    this.#matches = findTerminalMatches(buffer, query);
    this.#index = 0;
    return this.current;
  }

  /**
   * The buffer changed under an open find: recompute from what is there
   * now, keeping the reader on the same match when it survives and
   * clamping to the list that remains when it does not.
   */
  refresh(buffer: TerminalFindBuffer): TerminalFindMatch | null {
    if (this.#query.length === 0) return null;
    const before = this.current;
    this.#matches = findTerminalMatches(buffer, this.#query);
    const same = before === null ? -1 : this.#matches.findIndex(match =>
      match.line === before.line && match.column === before.column);
    this.#index = same >= 0
      ? same
      : Math.min(this.#index, Math.max(0, this.#matches.length - 1));
    return this.current;
  }

  /** Step with wrap-around in both directions. */
  step(delta: 1 | -1): TerminalFindMatch | null {
    if (this.#matches.length === 0) return null;
    const count = this.#matches.length;
    this.#index = (this.#index + delta + count) % count;
    return this.current;
  }

  clear(): void {
    this.#query = "";
    this.#matches = [];
    this.#index = 0;
  }
}

export type TerminalFindKeyAction = "open" | "close" | "next" | "previous";

/**
 * Which keys the find control owns. The platform find shortcut opens it
 * from the terminal; while it is open, Escape closes it and Enter /
 * Shift+Enter walk the matches. Everything else belongs to the input
 * field (or, when closed, to the shell) untouched.
 */
export function terminalFindKeyAction(
  event: {
    readonly key: string;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
    readonly altKey: boolean;
    readonly shiftKey: boolean;
  },
  open: boolean,
  platform: string,
): TerminalFindKeyAction | null {
  const primary = platform === "darwin"
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
  if (primary && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
    return "open";
  }
  if (!open) return null;
  if (event.key === "Escape") return "close";
  if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.altKey) {
    return event.shiftKey ? "previous" : "next";
  }
  return null;
}
