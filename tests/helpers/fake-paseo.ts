/**
 * A stand-in for the `paseo` CLI: `send`, `inspect`, `send --help` and `daemon
 * status` with the CLI's real exit codes and error shapes. Never the person's Paseo: it lives in a temp folder.
 * Like Paseo, it takes one message ID only once for each agent.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * What one `send` answers. `taken-then-failed`: Paseo takes it and the command
 * fails all the same. `hang`: it never answers.
 */
export type FakePaseoReply = "ok" | "AGENT_ARCHIVED" | "AGENT_NOT_FOUND" | "DAEMON_NOT_RUNNING" | "HOST_UPDATE_REQUIRED" | "unknown-option" | "error" | "taken-then-failed" | "hang";

/** `paseo send --help` as Paseo 0.17.3 really printed it, before `--message-id` and `--no-unarchive`. */
const OLD_SEND_HELP = `Usage: paseo send [options] <id> [prompt]

Send a message/task to an existing agent

Arguments:
  id                     Agent ID (or prefix)
  prompt                 The message to send

Options:
  --prompt <text>        Provide the message inline as a flag
  --prompt-file <path>   Read the message from a UTF-8 text file
  --image <path>         Attach image(s) to the message (default: [])
  --behavior <behavior>  Leave out unless the message cannot wait. From an
                         agent (PASEO_AGENT_ID set): queue (default) waits for
                         the running turn to end, steer joins it, interrupt
                         replaces it. From a person: interrupt (default) or
                         steer (choices: "queue", "steer", "interrupt")
  --no-wait              Return immediately without waiting for completion
  --json                 Output in JSON format
  --host <host>          Explicit daemon endpoint: host:port, TCP, socket, SSH,
                         or pairing URL (default: local home)
  --home <path>          Select a local daemon home (default: ~/.paseo)
  -o, --format <format>  output format: table, json, yaml (default: "table")
  -q, --quiet            minimal output (IDs only)
  --no-headers           omit table headers
  --no-color             disable colored output
  -v, --version          output the version number
  -h, --help             display help for command
`;

/** The same help with the two options as our Paseo build defines them (built from its source, not recorded). */
const NEW_SEND_HELP = OLD_SEND_HELP.replace(
  "  --json                 Output",
  `  --message-id <id>      Your ID for the message, so sending it again delivers
                         it once
  --no-unarchive         With --behavior queue: refuse an archived agent instead
                         of taking it out of the archive
  --json                 Output`,
);

/** What `send --help` answers. */
export type FakePaseoHelp = "new" | "old" | "fails" | "hangs";
/** What `daemon status --json` answers; unset, it goes by `daemon()`. */
export type FakePaseoStatus = "reachable" | "stopped" | "auth_required" | "not-json" | "fails" | "hangs";

export interface FakePaseoCall {
  command: "send" | "inspect" | "help" | "daemon";
  agent: string;
  argv: string[];
  env: Record<string, string>;
  pid: number;
  /** Whether the call before this one was still running when this one started. */
  previousAlive: boolean;
  file: { path: string; mode: number; text: string } | null;
}

export interface FakePaseo {
  root: string;
  /** The folder to put on PATH. */
  bin: string;
  program: string;
  calls(): FakePaseoCall[];
  sends(): FakePaseoCall[];
  /** The messages an agent really got, in order: a repeat of a taken ID is not one. */
  turns(): { agent: string; id: string; text: string }[];
  /** What the next `send` calls answer, in order; after them `ok` (or what the agent's state says). */
  reply(...replies: FakePaseoReply[]): void;
  /** `null`: the agent is there again. */
  agent(id: string, state: "archived" | "gone" | null): void;
  daemon(running: boolean): void;
  /** How the two reads of the Settings check answer. */
  checks(answers: { help?: FakePaseoHelp; status?: FakePaseoStatus }): void;
  remove(): void;
}

const PROGRAM = `
const { appendFileSync, readFileSync, renameSync, statSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const root = __ROOT__;
const read = (name, fallback) => { try { return JSON.parse(readFileSync(join(root, name), "utf8")); } catch { return fallback; } };
// Calls for two agents run at once: a file is replaced whole, and turns are only appended.
const write = (name, value) => { const next = join(root, name + "." + process.pid); writeFileSync(next, JSON.stringify(value)); renameSync(next, join(root, name)); };
const argv = process.argv.slice(2);
const command = argv[0] === "send" && argv[1] === "--help" ? "help" : argv[0];
const agent = command === "send" ? argv.at(-1) : argv[1];
const flag = (name) => { const at = argv.indexOf(name); return at >= 0 ? argv[at + 1] : null; };
const previous = read("last.json", null);
let previousAlive = false;
if (previous) try { process.kill(previous.pid, 0); previousAlive = true; } catch {}
write("last.json", { pid: process.pid });
const path = flag("--prompt-file");
const file = path ? { path, mode: statSync(path).mode & 0o777, text: readFileSync(path, "utf8") } : null;
appendFileSync(join(root, "calls.jsonl"), JSON.stringify({ command, agent, argv, env: process.env, pid: process.pid, previousAlive, file }) + "\\n");
const fail = (code, message) => { process.stderr.write(JSON.stringify({ error: { code, message } }, null, 2) + "\\n"); process.exit(1); };
const state = read("agents.json", {})[agent];
const down = read("daemon.json", true) === false;
// Blocks until the caller's limit kills it; ten minutes at most if nothing does.
const hang = () => { Bun.sleepSync(600_000); process.exit(1); };
const checks = read("checks.json", {});
if (command === "help") {
  if (checks.help === "hangs") hang();
  else if (checks.help === "fails") { process.stderr.write("error: it broke\\n"); process.exit(1); }
  else { process.stdout.write(checks.help === "old" ? __OLD_HELP__ : __NEW_HELP__); process.exit(0); }
}
if (command === "daemon") {
  const status = checks.status ?? (down ? "stopped" : "reachable");
  if (status === "hangs") hang();
  else if (status === "fails") fail("DAEMON_REPLACED", "Supervisor exited or was replaced during status observation.");
  else if (status === "not-json") { process.stdout.write("localDaemon: running\\n"); process.exit(0); }
  else {
    const localDaemon = status === "stopped" ? "stopped" : "running";
    const connectedDaemon = status === "stopped" ? "not_probed" : status;
    process.stdout.write(JSON.stringify({ home: "~/.paseo", localDaemon, connectedDaemon }, null, 2) + "\\n");
    process.exit(0);
  }
}
const take = () => appendFileSync(join(root, "turns.jsonl"), JSON.stringify({ agent, id: flag("--message-id"), text: file.text }) + "\\n");
if (command === "inspect") {
  if (down) fail("DAEMON_NOT_RUNNING", "Cannot connect to daemon at localhost:6767: connect ECONNREFUSED");
  if (state === "gone") fail("AGENT_NOT_FOUND", "Agent not found: " + agent);
  process.stdout.write(JSON.stringify({ Id: agent, Status: "idle", Archived: state === "archived" }, null, 2) + "\\n");
  process.exit(0);
}
const replies = read("replies.json", []);
const reply = replies.shift() ?? (down ? "DAEMON_NOT_RUNNING" : state === "archived" ? "AGENT_ARCHIVED" : state === "gone" ? "AGENT_NOT_FOUND" : "ok");
write("replies.json", replies);
if (reply === "hang") setInterval(() => {}, 1000);
else if (reply === "unknown-option") { process.stderr.write("error: unknown option '--no-unarchive'\\n"); process.exit(1); }
else if (reply === "error") fail("SEND_FAILED", "Failed to send message: the connection closed");
else if (reply === "taken-then-failed") { take(); fail("SEND_FAILED", "Failed to send message: Timeout waiting for message"); }
else if (reply !== "ok") fail(reply, "refused: " + reply);
else { take(); process.stdout.write(JSON.stringify({ agentId: agent, status: "queued", message: "Message queued" }, null, 2) + "\\n"); process.exit(0); }
`;

export function createFakePaseo(): FakePaseo {
  const root = mkdtempSync(join(tmpdir(), "fake-paseo-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const program = join(bin, "paseo");
  const body = PROGRAM.replace("__ROOT__", JSON.stringify(root)).replace("__OLD_HELP__", () => JSON.stringify(OLD_SEND_HELP)).replace("__NEW_HELP__", () => JSON.stringify(NEW_SEND_HELP));
  writeFileSync(program, `#!${process.execPath}\n${body}`);
  chmodSync(program, 0o755);
  const read = <T>(name: string, fallback: T): T => (existsSync(join(root, name)) ? (JSON.parse(readFileSync(join(root, name), "utf8")) as T) : fallback);
  const write = (name: string, value: unknown) => writeFileSync(join(root, name), JSON.stringify(value));
  const lines = <T>(name: string): T[] => (existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as T) : []);
  const calls = () => lines<FakePaseoCall>("calls.jsonl");
  return {
    root,
    bin,
    program,
    calls,
    sends: () => calls().filter((call) => call.command === "send"),
    turns: () => {
      const taken = lines<{ agent: string; id: string; text: string }>("turns.jsonl");
      return taken.filter((turn, at) => taken.findIndex((other) => other.agent === turn.agent && other.id === turn.id) === at);
    },
    reply: (...replies) => write("replies.json", replies),
    agent: (id, state) => {
      const agents = read<Record<string, string>>("agents.json", {});
      if (state) agents[id] = state;
      else delete agents[id];
      write("agents.json", agents);
    },
    daemon: (running) => write("daemon.json", running),
    checks: (answers) => write("checks.json", answers),
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}
