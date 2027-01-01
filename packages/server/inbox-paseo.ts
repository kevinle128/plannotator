/**
 * The Paseo wake: the person's root, reply or tag for a Claude Code or Codex
 * agent in Paseo goes into its session with `paseo send`, behind its running
 * turn, once.
 *
 * Order, claims, retries and "may have gone, never sent again" are the shared
 * wake's (inbox-vibe-wake.ts). Around it:
 *
 *  - an agent Paseo says is archived or unknown is away: its items wait, and
 *    while one does, `paseo inspect` asks once a minute whether it is back. A
 *    call from the agent says so at once. Away is kept in memory only: after a
 *    restart the first send finds out again;
 *  - a send whose result is unknown is made once more 30 seconds later, with
 *    the same message ID and text. Paseo takes one ID once for each agent, so
 *    this cannot run it twice. Only a clear success of that repeat counts.
 *
 * A session stays in the shared wake's set while it is away: a session left out
 * loses its claim, and an item that may have gone would then be sent again.
 */

import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_PASEO_HOST, INBOX_PASEO_NAME, isPaseoAgentId, type InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { AgentEnvironment, AgentRunResult } from "./inbox-agents";
import type { LaunchDelivery, LaunchTurnText } from "./inbox-launch-host";
import { createInboxVibeWake } from "./inbox-vibe-wake";

/** The `paseo` of the desktop app, for a Mac where none is on PATH. */
export const PASEO_APP_PROGRAM = "/Applications/Paseo.app/Contents/Resources/bin/paseo";

const SEND_TIMEOUT_MS = 30_000;
const REPEAT_AFTER_MS = 30_000;
const AWAY_LOOK_MS = 60_000;
/** All a `paseo` call gets: no `PASEO_AGENT_ID`, so the message reads as the person's, and no agent's variables. */
const PASEO_ENV_KEYS = ["HOME", "USER", "LOGNAME", "PATH", "TMPDIR", "LANG"] as const;

/**
 * What `paseo send` answered: `taken` (exit 0); `archived`, `not_found`,
 * `no_daemon` and `too_old` took nothing; `unknown` may have taken it.
 */
export type PaseoSendResult = "taken" | "archived" | "not_found" | "no_daemon" | "too_old" | "unknown";

const REFUSALS: Readonly<Record<string, PaseoSendResult>> = {
  AGENT_ARCHIVED: "archived",
  AGENT_NOT_FOUND: "not_found",
  DAEMON_NOT_RUNNING: "no_daemon",
  HOST_UPDATE_REQUIRED: "too_old",
};

export function findPaseo(environment: AgentEnvironment, appProgram: string | null): string | null {
  return environment.which("paseo") ?? (appProgram && existsSync(appProgram) ? appProgram : null);
}

export function runPaseo(environment: AgentEnvironment, argv: readonly string[], timeoutMs: number): Promise<AgentRunResult> {
  const env = Object.fromEntries(PASEO_ENV_KEYS.flatMap((key) => (environment.env[key] === undefined ? [] : [[key, environment.env[key]!]])));
  return environment.run(argv, { timeoutMs, cleanEnv: true, env });
}

/** The `error.code` of a `--json` failure, which the CLI writes to stderr. */
function errorCodeOf(stderr: string): string | null {
  try {
    const parsed = JSON.parse(stderr.slice(stderr.indexOf("{"), stderr.lastIndexOf("}") + 1)) as { error?: { code?: unknown } };
    return typeof parsed.error?.code === "string" ? parsed.error.code : null;
  } catch {
    return null;
  }
}

/** The text goes in a file only this person can read: a command line has a length limit and others can list it. */
export async function sendToPaseo(call: { environment: AgentEnvironment; program: string; agent: string; messageId: string; text: string; timeoutMs: number }): Promise<{ result: PaseoSendResult; detail: string }> {
  const folder = mkdtempSync(join(tmpdir(), "plannotator-paseo-"));
  try {
    const file = join(folder, "message.txt");
    writeFileSync(file, call.text, { mode: 0o600 });
    const run = await runPaseo(call.environment, [call.program, "send", "--no-wait", "--behavior", "queue", "--no-unarchive", "--message-id", call.messageId, "--prompt-file", file, "--json", call.agent], call.timeoutMs);
    if (run.timedOut) return { result: "unknown", detail: `no answer in ${call.timeoutMs / 1000} s` };
    if (run.exitCode === 0) return { result: "taken", detail: "" };
    const code = errorCodeOf(run.stderr);
    const detail = code ?? (run.stderr.trim().split("\n")[0]?.slice(0, 200) || `exit ${run.exitCode}`);
    // A CLI from before these options stops on them, before it connects.
    if (code === null && /^error: unknown option /m.test(run.stderr)) return { result: "too_old", detail };
    return { result: (code && REFUSALS[code]) || "unknown", detail };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export async function inspectPaseoAgent(call: { environment: AgentEnvironment; program: string; agent: string; timeoutMs: number }): Promise<"here" | "away" | "unknown"> {
  const run = await runPaseo(call.environment, [call.program, "inspect", call.agent, "--json"], call.timeoutMs);
  if (run.timedOut) return "unknown";
  if (run.exitCode !== 0) return errorCodeOf(run.stderr) === "AGENT_NOT_FOUND" ? "away" : "unknown";
  try {
    const { Archived } = JSON.parse(run.stdout) as { Archived?: unknown };
    return Archived === true ? "away" : Archived === false ? "here" : "unknown";
  } catch {
    return "unknown";
  }
}

/** The time the wake goes by (tests). */
export interface InboxPaseoClock {
  now(): number;
  /** Run `run` once, `ms` from now; the answer cancels it. */
  after(ms: number, run: () => void): () => void;
}

const REAL_CLOCK: InboxPaseoClock = {
  now: Date.now,
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    (timer as { unref?: () => void }).unref?.();
    return () => clearTimeout(timer);
  },
};

export interface InboxPaseoWake {
  /** Whether a message from this host and session wakes it: a Paseo agent, when there is a `paseo` to send with. */
  wakes(host: unknown, session: unknown): boolean;
  /** `dead` while Paseo says the agent is archived or unknown; `alive` for any other agent of the store; else null. */
  status(session: string): "alive" | "dead" | null;
  uncertain(session: string, itemId: string): boolean;
  uncertainItems(session: string): string[];
  /** A call from the agent reached the Inbox: it is there. */
  noteToolCall(session: string): void;
  sweep(): Promise<void>;
  stop(): void;
}

export function createInboxPaseoWake(options: {
  store: InboxStore;
  environment: AgentEnvironment;
  /** The wake command for an item and the session it goes to (the bridge's `replyCommand`). */
  commandOf: (item: InboxMessage, session: string) => InboxReplyCommand;
  /** Nothing goes to this session now (its Inbox is off). */
  hold: (session: string) => boolean;
  /** An item not to hand at all. */
  skip?: (item: InboxMessage, session: string) => boolean;
  /** The app's own `paseo` (PASEO_APP_PROGRAM); null to look on PATH only. */
  appProgram: string | null;
  clock?: InboxPaseoClock;
  sendTimeoutMs?: number;
  log?: (line: string) => void;
}): InboxPaseoWake {
  const { store, environment } = options;
  const clock = options.clock ?? REAL_CLOCK;
  const timeoutMs = options.sendTimeoutMs ?? SEND_TIMEOUT_MS;
  const program = () => findPaseo(environment, options.appProgram);
  let stopped = false;

  /** The sessions that are away, each with whether the next hand-off asks Paseo again. */
  const away = new Map<string, boolean>();
  let cancelLook: (() => void) | null = null;
  /** Armed only by a hand-off an away session held, so it stops by itself once nothing waits. */
  const lookLater = () => {
    cancelLook ??= clock.after(AWAY_LOOK_MS, () => {
      cancelLook = null;
      for (const session of away.keys()) away.set(session, true);
      void shared.sweep();
    });
  };

  /** The waits before a repeat, each ended early by `stop`. */
  const waits = new Set<() => void>();
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      const end = () => {
        waits.delete(end);
        cancel();
        resolve();
      };
      const cancel = clock.after(ms, end);
      waits.add(end);
    });

  const deliver = async (session: string, compose: LaunchTurnText): Promise<LaunchDelivery> => {
    if (options.hold(session)) return "hold";
    const found = program();
    if (!found) return { failed: "no `paseo` program on this computer" };
    if (away.get(session) === true) {
      away.set(session, false);
      if ((await inspectPaseoAgent({ environment, program: found, agent: session, timeoutMs })) === "here") away.delete(session);
    }
    if (away.has(session)) {
      lookLater();
      return "hold";
    }
    const turn = compose();
    if (!turn) return "hold";
    const send = () => sendToPaseo({ environment, program: found, agent: session, messageId: turn.item, text: turn.text, timeoutMs });
    const first = await send();
    switch (first.result) {
      case "taken":
        return "delivered";
      case "archived":
      case "not_found":
        away.set(session, false);
        lookLater();
        return "hold";
      case "no_daemon":
        return { failed: first.detail };
      case "too_old":
        return { failed: `${first.detail}. Update Paseo: this Inbox needs a version with \`paseo send --no-unarchive\`` };
    }
    await pause(REPEAT_AFTER_MS);
    if (stopped || options.hold(session)) return { uncertain: first.detail };
    // From here the first send may have been taken, so nothing but success says anything: not a refusal, not an error.
    const second = await send().catch((error: unknown) => ({ result: "unknown" as const, detail: error instanceof Error ? error.message : String(error) }));
    return second.result === "taken" ? "delivered" : { uncertain: `${first.detail}, then ${second.detail}` };
  };

  const shared = createInboxVibeWake({
    store,
    commandOf: options.commandOf,
    deliver,
    launched: () => new Set([...store.agentSessionsOfHost(INBOX_PASEO_HOST), ...store.wakingSessionsOfHost(INBOX_PASEO_HOST)].filter(isPaseoAgentId)),
    ...(options.skip ? { skip: options.skip } : {}),
    agent: { host: INBOX_PASEO_HOST, name: INBOX_PASEO_NAME, claimDir: "paseo-deliver" },
    now: () => clock.now(),
    ...(options.log ? { log: options.log } : {}),
  });

  return {
    wakes: (host, session) => host === INBOX_PASEO_HOST && isPaseoAgentId(session) && program() !== null,
    status: (session) => (away.has(session) ? "dead" : shared.status(session)),
    uncertain: shared.uncertain,
    uncertainItems: shared.uncertainItems,
    noteToolCall: (session) => {
      if (away.delete(session)) void shared.sweep();
    },
    sweep: shared.sweep,
    stop: () => {
      stopped = true;
      cancelLook?.();
      for (const end of [...waits]) end();
      shared.stop();
    },
  };
}
