/**
 * Paseo's pure parts (packages/server/inbox-paseo.ts sends).
 *
 * Paseo runs Claude Code and Codex, and sets PASEO_AGENT_ID in what an agent
 * starts. A Claude or Codex shell there is recorded as that Paseo agent, so
 * the Inbox can put the person's reply into its session with `paseo send`.
 */

/** The host id a Paseo agent is recorded under. */
export const INBOX_PASEO_HOST = "paseo";

/** How the person sees Paseo itself. A Claude Code or Codex agent in it keeps its own name. */
export const INBOX_PASEO_NAME = "Paseo";

/** The variable Paseo sets for an agent's processes. */
export const INBOX_PASEO_AGENT_ENV = "PASEO_AGENT_ID";

const PASEO_AGENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A whole agent id only: Paseo also takes a prefix or a title, which may name another agent. */
export function isPaseoAgentId(value: unknown): value is string {
  return typeof value === "string" && PASEO_AGENT_ID.test(value);
}

/** Whether answers can reach Paseo agents on this computer (Settings → Agents; packages/server/inbox-paseo-settings.ts). */
export interface InboxPaseoStatus {
  state: "connected" | "not_running" | "too_old" | "not_found" | "unknown";
  /** Only with `too_old`: the program, as the page shows paths. */
  path?: string;
}
