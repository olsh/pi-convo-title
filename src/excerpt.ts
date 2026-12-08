import type { ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";

export const maxExcerptLength = 8_000;
const maxMessages = 18;
const maxMessageLength = 1_400;

export function completedUserTurns(branch: readonly SessionEntry[]): number {
  let count = 0;
  let pending = false;
  for (const entry of branch) {
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role === "user") pending = true;
    if (message.role === "assistant" && message.stopReason === "stop" && pending) {
      count++;
      pending = false;
    }
  }
  return count;
}

type Projection = ReturnType<ExtensionContext["sessionManager"]["buildSessionProjection"]>;

export function conversationExcerpt(projection: Projection): string | undefined {
  const rows: string[] = [];
  let size = 2; // JSON array brackets.
  for (const { sourceEntry, messages } of [...projection.entries].reverse()) {
    if (sourceEntry.type !== "message") continue;
    for (const message of [...messages].reverse()) {
      if (message.role !== "user" && message.role !== "assistant") continue;
      if (message.role === "assistant" && (message.stopReason === "error" || message.stopReason === "aborted")) continue;
      const parts = typeof message.content === "string"
        ? [message.content]
        : message.content.flatMap((block) => block.type === "text" ? [block.text] : []);

      // Pi's CLI can flatten @file attachments into plain user text. Drop the
      // containing message instead of trusting file-controlled closing tags.
      if (message.role === "user" && parts.some((part) => /<file\s+name\s*=/iu.test(part))) continue;

      let text = "";
      for (const part of parts) {
        const space = maxMessageLength - text.length - (text ? 1 : 0);
        if (space <= 0) break;
        const chunk = part.trim().slice(0, space);
        if (chunk) text += (text ? "\n" : "") + chunk;
      }
      if (!text) continue;
      const row = JSON.stringify({ role: message.role, text: text.toWellFormed() });
      const cost = row.length + (rows.length > 0 ? 1 : 0);
      if (size + cost > maxExcerptLength) continue;
      rows.push(row);
      size += cost;
      if (rows.length === maxMessages) return "[" + rows.reverse().join(",") + "]";
    }
  }
  return rows.length ? "[" + rows.reverse().join(",") + "]" : undefined;
}
