import { toolDisplayName } from "../../shared/toolNames.js";
import type { IpcEvent } from "../../shared/types.js";

function firstLine(text: string): string {
  const line = text.trim().split(/[\r\n]/, 1)[0] ?? "";
  return Array.from(line).slice(0, 100).join("");
}

export function chatNotice(event: IpcEvent) {
  if (event.kind === "permission-request") {
    const { sessionId, pendingId, toolName } = event.permission;
    return { sessionId, pendingId, body: "Needs your approval: " + (toolName ? toolDisplayName(toolName) : "a tool") };
  }
  if (event.kind === "turn-error") {
    return { sessionId: event.sessionId, body: "Stopped: " + (firstLine(event.message) || "error") };
  }
  if (event.kind === "turn-result") {
    const { stopReason, finalMessage } = event.result;
    return {
      sessionId: event.sessionId,
      body: stopReason === "completed" ? firstLine(finalMessage) || "Turn finished" : "Stopped: " + stopReason,
    };
  }
  return undefined;
}

// The daemon can emit a result followed by a diagnostic error for the same turn.
export function createChatNoticeReader() {
  let lastResult: { sessionId: string; operationId: string } | undefined;
  return (event: IpcEvent) => {
    if (event.kind === "turn-result" && event.operationId) {
      lastResult = { sessionId: event.sessionId, operationId: event.operationId };
    } else if (event.kind === "turn-error" && lastResult
      && lastResult.sessionId === event.sessionId && lastResult.operationId === event.operationId) {
      return undefined;
    }
    return chatNotice(event);
  };
}
