/**
 * A message whose alert an older version held, written as that version stored it: `alert_held_until` on the
 * message's line in the log. Nothing writes the field now. Call it before the Inbox opens the folder.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function holdAsAnOlderVersionDid(dataDir: string, messageId: string, until = new Date(Date.now() + 60_000).toISOString()): void {
  const projects = join(dataDir, "inbox", "projects");
  for (const project of readdirSync(projects)) {
    const file = join(projects, project, "messages.jsonl");
    let found = false;
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const lines = text.split("\n").map((line) => {
      if (!line.includes(messageId)) return line;
      const parsed = JSON.parse(line) as { id: string; record: Record<string, unknown> };
      if (parsed.id !== messageId) return line;
      found = true;
      return JSON.stringify({ ...parsed, record: { ...parsed.record, alert_held_until: until } });
    });
    if (!found) continue;
    writeFileSync(file, lines.join("\n"));
    return;
  }
  throw new Error(`no message ${messageId} under ${projects}`);
}
