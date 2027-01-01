/**
 * Paseo in Settings → Agents: whether `paseo` is on this computer, new enough
 * for the sending (inbox-paseo.ts) and running. Two short runs of the program
 * a send would use, made when the page asks. Nothing is written or kept.
 */

import type { InboxPaseoStatus } from "@plannotator/core/inbox-types";
import { agentHomeAllowed, displayPath, type AgentEnvironment } from "./inbox-agents";
import { findPaseo, runPaseo } from "./inbox-paseo";

/** `limitMs` holds for both runs together. */
export async function paseoSettingsStatus(environment: AgentEnvironment, appProgram: string | null, limitMs = 10_000): Promise<InboxPaseoStatus> {
  // A test run starts a program only for a scratch home (never the person's real Paseo).
  const program = agentHomeAllowed(environment) ? findPaseo(environment, appProgram) : null;
  if (!program) return { state: "not_found" };
  const deadline = Date.now() + limitMs;
  const help = await runPaseo(environment, [program, "send", "--help"], limitMs);
  if (help.timedOut || help.exitCode !== 0) return { state: "unknown" };
  if (!help.stdout.includes("--message-id") || !help.stdout.includes("--no-unarchive")) return { state: "too_old", path: displayPath(program, environment)! };
  const left = deadline - Date.now();
  if (left <= 0) return { state: "unknown" };
  const run = await runPaseo(environment, [program, "daemon", "status", "--json"], left);
  if (run.timedOut || run.exitCode !== 0) return { state: "unknown" };
  try {
    const { connectedDaemon, localDaemon } = JSON.parse(run.stdout) as { connectedDaemon?: unknown; localDaemon?: unknown };
    if (connectedDaemon === "reachable") return { state: "connected" };
    return { state: localDaemon === "stopped" ? "not_running" : "unknown" };
  } catch {
    return { state: "unknown" };
  }
}
