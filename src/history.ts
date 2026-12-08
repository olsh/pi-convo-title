import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { isModelRef, type ModelRef } from "./config.ts";
import { failures, type Failure } from "./generate.ts";

export const entryType = "pi-convo-title.v1";

export type AutomaticStage = "initial" | "refinement";

export type HistoryEntry =
  | { kind: "attempt"; sessionId: string; stage: AutomaticStage }
  | { kind: "title"; nameId: string; actual: ModelRef }
  | { kind: "failure"; configured: ModelRef; failure: Failure };

export function inspectHistory(entries: readonly SessionEntry[], sessionId: string) {
  let nameEntry: Extract<SessionEntry, { type: "session_info" }> | undefined;
  let lastTitle: Extract<HistoryEntry, { kind: "title" }> | undefined;
  let lastFailure: Extract<HistoryEntry, { kind: "failure" }> | undefined;
  let initialAttempted = false;
  let refinementAttempted = false;

  // Pi treats the latest session_info as session-wide, regardless of tree
  // navigation. Only the exact name entry written by us is ours, not another
  // entry with identical text.
  for (const entry of entries) {
    if (entry.type === "session_info") nameEntry = entry;
    if (entry.type !== "custom" || entry.customType !== entryType) continue;
    const data: unknown = entry.data;
    if (!data || typeof data !== "object" || !("kind" in data)) continue;
    if (data.kind === "attempt" && "sessionId" in data && data.sessionId === sessionId) {
      // Legacy attempts already ran at the configured threshold.
      if (!("stage" in data) || data.stage === "refinement") refinementAttempted = true;
      else if (data.stage === "initial") initialAttempted = true;
    }
    if (data.kind === "title" && "nameId" in data && typeof data.nameId === "string"
      && "actual" in data && isModelRef(data.actual)) {
      lastTitle = { kind: "title", nameId: data.nameId, actual: data.actual };
      lastFailure = undefined;
    }
    if (data.kind === "failure" && "configured" in data && isModelRef(data.configured)
      && "failure" in data && typeof data.failure === "string" && Object.hasOwn(failures, data.failure)) {
      lastFailure = { kind: "failure", configured: data.configured, failure: data.failure as Failure };
    }
  }
  const nameSource = !nameEntry ? "unset" : nameEntry.id === lastTitle?.nameId ? "generated" : "protected";
  return { nameEntry, nameSource, initialAttempted, refinementAttempted, lastTitle, lastFailure };
}
