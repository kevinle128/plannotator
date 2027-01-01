/**
 * The person's answers to Claude Code and Codex agents in Paseo, in a real
 * in-process Inbox with a fake `paseo`. The agents send as the stdio shim
 * does for them; the Inbox's waits go by a test clock.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxThread } from "@plannotator/core/inbox-types";
import { writeInboxSessionOff } from "@plannotator/shared/inbox/session-off-file";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createFakePaseo, type FakePaseo, type FakePaseoReply } from "../../tests/helpers/fake-paseo";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { createAgentEnvironmentFor, liveAgentRunCount } from "./inbox-agents";
import { startInboxServer, type InboxServer } from "./inbox";
import { INBOX_REPLY_ARRIVES_TEXT } from "./inbox-mcp";
import type { InboxPaseoClock } from "./inbox-paseo";

realProcessTimeout();

const A = "7c1e4b0a-2f9d-4a6b-8c3e-5d1f7a9b2c4e";
const B = "b2d9f6a1-3c4e-4f58-9a0b-1c2d3e4f5a6b";
const THREAD = "019a7d3e-5c1b-7f20-9b8e-2d4c6a8e0f13";

function testClock() {
  let now = Date.now();
  const timers = new Set<{ at: number; run: () => void }>();
  return {
    now: () => now,
    after: (ms: number, run: () => void) => {
      const timer = { at: now + ms, run };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
    /** The time until each timer that waits. */
    waiting: () => [...timers].map((timer) => timer.at - now),
    advance(ms: number) {
      now += ms;
      for (const timer of [...timers]) {
        if (timer.at > now) continue;
        timers.delete(timer);
        timer.run();
      }
    },
  } satisfies InboxPaseoClock & Record<string, unknown>;
}

const servers: InboxServer[] = [];
const clients: Client[] = [];
const fakes: FakePaseo[] = [];
const roots: string[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  // A `paseo` that hangs ends at its time limit.
  await until(() => liveAgentRunCount() === 0);
  for (const fake of fakes.splice(0)) fake.remove();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function until(check: () => boolean | Promise<boolean>, ms = 15_000) {
  for (let waited = 0; waited < ms; waited += 20) {
    if (await check()) return;
    await Bun.sleep(20);
  }
  throw new Error("timed out");
}

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "paseo-wake-")));
  roots.push(root);
  const fake = createFakePaseo();
  fakes.push(fake);
  const dataDir = join(root, "data");
  const project = join(root, "ledger");
  const home = join(root, "home");
  mkdirSync(project, { recursive: true });
  mkdirSync(home, { recursive: true });
  // A `codex` beside it that only records what it was asked.
  const codexLog = join(root, "codex.log");
  writeFileSync(join(fake.bin, "codex"), `#!/bin/sh\necho "$@" >> '${codexLog}'\necho 'codex-cli 9.0.0'\n`);
  chmodSync(join(fake.bin, "codex"), 0o755);
  const environment = createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: `${fake.bin}:/usr/bin:/bin` } });
  const clock = testClock();
  const start = async (sendTimeoutMs = 10_000) => {
    const server = await startInboxServer({ dataDir, agentEnvironment: environment, codexWake: { extraClis: [] }, paseoWake: { clock, sendTimeoutMs, log: () => {} } });
    servers.push(server);
    return server;
  };
  const codexCalls = () => (existsSync(codexLog) ? readFileSync(codexLog, "utf8").split("\n").filter(Boolean) : []);
  return { root, fake, dataDir, project, clock, start, codexCalls };
}

type World = Awaited<ReturnType<typeof world>>;

/** `send_message` as the shim sends it for a Paseo agent. */
async function ask(w: World, server: InboxServer, session: string, body: string, options: { name?: string; reply_to?: string; meta?: Record<string, unknown> } = {}) {
  const codex = options.name === "Codex";
  const client = new Client({ name: codex ? "codex-mcp-client" : "claude-code", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const result = await client.callTool({
    name: "send_message",
    arguments: { body, project_path: w.project, agent_session: session, agent_host: "paseo", agent_name: options.name ?? "Claude Code", ...(options.reply_to ? { reply_to: options.reply_to } : {}) },
    ...(options.meta ? { _meta: options.meta } : {}),
  });
  const text = (result.content as { text: string }[])[0]!.text;
  expect(result.isError ? text : null).toBeNull();
  return { ...(result.structuredContent as { message_id: string; thread_id: string }), text };
}

const base = (server: InboxServer) => `http://127.0.0.1:${server.port}`;

let replies = 0;
async function reply(server: InboxServer, messageId: string, words: string, tags?: { host: string; session: string }[]): Promise<string> {
  const response = await fetch(`${base(server)}/api/inbox/messages/${messageId}/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: `k-${replies++}`, words, ...(tags ? { tags } : {}) }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { reply: { id: string } }).reply.id;
}

const thread = async (server: InboxServer, id: string) => ((await (await fetch(`${base(server)}/api/inbox/threads/${id}`)).json()) as { thread: InboxThread }).thread;
const message = async (server: InboxServer, threadId: string, id: string) => (await thread(server, threadId)).messages.find((one) => one.id === id)!;
/** What the person's list says of the thread's last answer. */
async function row(server: InboxServer, threadId: string) {
  const list = (await (await fetch(`${base(server)}/api/inbox/threads`)).json()) as { sections: { threads: { thread_id: string; delivery: { state: string; reason: string } | null }[] }[] };
  const found = list.sections.flatMap((section) => section.threads).find((one) => one.thread_id === threadId)!.delivery;
  return found && { state: found.state, reason: found.reason };
}
const claims = (w: World) => (existsSync(join(w.dataDir, "inbox", "paseo-deliver")) ? readdirSync(join(w.dataDir, "inbox", "paseo-deliver")) : []);

/** Look again, and let every `paseo` call it starts end. */
async function settle(server: InboxServer) {
  for (let pass = 0; pass < 2; pass++) {
    await server.paseoWake.sweep();
    await until(() => liveAgentRunCount() === 0);
    await Bun.sleep(30);
  }
}
const sends = async (w: World, count: number) => until(() => w.fake.sends().length >= count && liveAgentRunCount() === 0);
/** The limit for a `paseo` that hangs: long enough for the fake to start and record its call on a busy machine. */
const HANG_LIMIT_MS = 5_000;

/** The Inbox's own switch for one session, as `plannotator inbox off` and `on` set it. */
async function inboxSwitch(w: World, server: InboxServer, session: string, off: boolean) {
  writeInboxSessionOff(w.dataDir, "paseo", session, off);
  const response = await fetch(`${base(server)}/api/inbox/control/session-off`, {
    method: "POST",
    headers: { Authorization: `Bearer ${server.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ session }),
  });
  expect(await response.json()).toEqual({ off });
}

describe("an answer to a Paseo agent", () => {
  test("goes only to the agent that asked, once, also over more looks and a restart", async () => {
    const w = await world();
    const server = await w.start();
    const first = await ask(w, server, A, "Ship the worker today?");
    const second = await ask(w, server, B, "Drop the old column?", { name: "Codex" });
    const answer = await reply(server, first.message_id, "Yes, ship it.");
    await sends(w, 1);
    await settle(server);
    expect(w.fake.sends().map((call) => call.agent)).toEqual([A]);
    expect(w.fake.turns()[0]!.text).toContain("Yes, ship it.");
    expect((await message(server, first.thread_id, answer)).delivery).toMatchObject({ host: "paseo", session: A });
    expect(second.thread_id).not.toBe(first.thread_id);

    server.stop();
    const again = await w.start();
    await settle(again);
    expect(w.fake.sends()).toHaveLength(1);
  });

  test("the Inbox stops between the claim and the result: not sent again, and the window says it is saved", async () => {
    const w = await world();
    const server = await w.start(HANG_LIMIT_MS);
    const sent = await ask(w, server, A, "Ship the worker today?");
    w.fake.reply("hang");
    const answer = await reply(server, sent.message_id, "Yes.");
    await until(() => w.fake.sends().length === 1);
    expect(claims(w)).toHaveLength(1);
    server.stop();
    await until(() => liveAgentRunCount() === 0);

    const again = await w.start();
    await settle(again);
    expect(w.fake.sends()).toHaveLength(1);
    expect((await message(again, sent.thread_id, answer)).delivery ?? null).toBeNull();
    expect(again.paseoWake.uncertain(A, answer)).toBe(true);
    expect(await row(again, sent.thread_id)).toEqual({ state: "saved", reason: "reads" });
  });

  test("an archived agent: the answer is kept, the window says its session ended, and it goes at the next minute's check once the agent is back", async () => {
    const w = await world();
    const server = await w.start();
    const sent = await ask(w, server, A, "Ship the worker today?");
    w.fake.agent(A, "archived");
    const answer = await reply(server, sent.message_id, "Yes.");
    await sends(w, 1);
    await settle(server);
    expect((await message(server, sent.thread_id, answer)).delivery ?? null).toBeNull();
    expect(claims(w)).toEqual([]);
    expect((await row(server, sent.thread_id))!.reason).toBe("ended");
    expect(w.fake.calls().map((call) => call.command)).toEqual(["send"]);

    // Still archived a minute later: asked, not sent.
    w.clock.advance(60_000);
    await until(() => w.fake.calls().length === 2 && liveAgentRunCount() === 0);
    await settle(server);
    expect(w.fake.calls().map((call) => call.command)).toEqual(["send", "inspect"]);

    w.fake.agent(A, null);
    w.clock.advance(60_000);
    await sends(w, 2);
    await settle(server);
    expect(w.fake.calls().map((call) => call.command)).toEqual(["send", "inspect", "inspect", "send"]);
    expect((await message(server, sent.thread_id, answer)).delivery).toMatchObject({ session: A });
    // Nothing waits, so no timer either.
    w.clock.advance(60_000);
    expect(w.clock.waiting()).toEqual([]);
  });

  test("an agent that never comes back keeps its answer over a restart, and no other session gets it", async () => {
    const w = await world();
    const server = await w.start();
    const sent = await ask(w, server, A, "Ship the worker today?");
    await ask(w, server, B, "And the worker's twin?");
    w.fake.agent(A, "gone");
    const answer = await reply(server, sent.message_id, "Yes.");
    await sends(w, 1);
    await settle(server);
    server.stop();

    const again = await w.start();
    await sends(w, 2);
    await settle(again);
    expect(w.fake.sends().map((call) => call.agent)).toEqual([A, A]);
    expect((await message(again, sent.thread_id, answer)).delivery ?? null).toBeNull();
    expect((await row(again, sent.thread_id))!.reason).toBe("ended");
  });

  test("a call from an agent that was away, a read too, sends what waits at once", async () => {
    const w = await world();
    const server = await w.start();
    const sent = await ask(w, server, A, "Ship the worker today?");
    const other = await ask(w, server, A, "And its twin?");
    w.fake.agent(A, "archived");
    await reply(server, sent.message_id, "Yes.");
    await sends(w, 1);
    await settle(server);
    w.fake.agent(A, null);
    // As the shim sends a read: the session, and no host.
    await clients.at(-1)!.callTool({ name: "read_thread", arguments: { thread_id: other.thread_id, agent_session: A } });
    await sends(w, 2);
    await settle(server);
    expect(w.fake.turns()).toHaveLength(1);
  });

  test("Paseo not running: kept, and sent once when it runs again, with no new message", async () => {
    const w = await world();
    const server = await w.start();
    const sent = await ask(w, server, A, "Ship the worker today?");
    w.fake.daemon(false);
    const answer = await reply(server, sent.message_id, "Yes.");
    await sends(w, 1);
    await settle(server);
    expect(w.fake.sends()).toHaveLength(1);
    expect(claims(w)).toEqual([]);
    expect(await row(server, sent.thread_id)).toMatchObject({ state: "queued" });

    w.fake.daemon(true);
    w.clock.advance(30_000);
    await settle(server);
    await settle(server);
    expect(w.fake.sends()).toHaveLength(2);
    expect(w.fake.turns()).toHaveLength(1);
    expect((await message(server, sent.thread_id, answer)).delivery).toMatchObject({ session: A });
  });

  test("Paseo not running, then a restart of the Inbox: sent once", async () => {
    const w = await world();
    const server = await w.start();
    const sent = await ask(w, server, A, "Ship the worker today?");
    w.fake.daemon(false);
    await reply(server, sent.message_id, "Yes.");
    await sends(w, 1);
    await settle(server);
    server.stop();
    w.fake.daemon(true);

    const again = await w.start();
    await sends(w, 2);
    await settle(again);
    expect(w.fake.sends()).toHaveLength(2);
    expect(w.fake.turns()).toHaveLength(1);
  });

  test("an answer to an old question with no session is never sent, also after a Paseo agent writes in its thread", async () => {
    const w = await world();
    const store = InboxStore.open(w.dataDir);
    const project = store.ensureProject({ name: "ledger", root: w.project });
    const asked = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", name: "Claude Code" }, body: "An old question?" }).message;
    const old = store.sendReply(asked.id, { words: "An old answer.", idempotency_key: "old" }).reply;

    const server = await w.start();
    await ask(w, server, A, "A newer note in the same thread.", { reply_to: asked.id });
    await settle(server);
    // The Inbox has the old question and its answer, and the new agent wrote beside them.
    expect((await thread(server, asked.id)).messages).toHaveLength(3);
    expect((await message(server, asked.id, old.id)).delivery ?? null).toBeNull();
    w.clock.advance(60_000);
    await settle(server);
    expect(w.fake.calls()).toEqual([]);
  });

  test("with the agent's Inbox off nothing is sent; on again, it goes once, with no new message", async () => {
    const w = await world();
    const server = await w.start();
    const sent = await ask(w, server, A, "Ship the worker today?");
    await inboxSwitch(w, server, A, true);
    await reply(server, sent.message_id, "Yes.");
    await settle(server);
    expect(w.fake.calls()).toEqual([]);

    await inboxSwitch(w, server, A, false);
    await sends(w, 1);
    await settle(server);
    expect(w.fake.sends()).toHaveLength(1);
  });

  test("goes to the agent whose message it answers, and once to each when it also tags the other", async () => {
    const w = await world();
    const server = await w.start();
    const first = await ask(w, server, A, "Ship the worker today?");
    const second = await ask(w, server, B, "And the old column?", { name: "Codex", reply_to: first.message_id });
    await reply(server, second.message_id, "Keep it.");
    await sends(w, 1);
    await settle(server);
    expect(w.fake.sends().map((call) => call.agent)).toEqual([B]);

    await reply(server, first.message_id, "Yes, and tell the other one.", [{ host: "paseo", session: B }]);
    await sends(w, 3);
    await settle(server);
    expect(w.fake.sends().map((call) => call.agent).sort()).toEqual([A, B, B]);
    // One message ID, two agents: each takes it.
    expect(w.fake.turns().filter((turn) => turn.text.includes("tell the other one")).map((turn) => turn.agent).sort()).toEqual([A, B]);
  });

  test("three answers that wait together are one send, oldest first, each recorded once", async () => {
    const w = await world();
    const server = await w.start();
    const sent = await ask(w, server, A, "Ship the worker today?");
    await inboxSwitch(w, server, A, true);
    const ids = [await reply(server, sent.message_id, "First."), await reply(server, sent.message_id, "Second."), await reply(server, sent.message_id, "Third.")];
    await inboxSwitch(w, server, A, false);
    await sends(w, 1);
    await settle(server);
    expect(w.fake.sends()).toHaveLength(1);
    const text = w.fake.turns()[0]!.text;
    expect([text.indexOf("First."), text.indexOf("Second."), text.indexOf("Third.")].every((at, index, all) => at >= 0 && (index === 0 || at > all[index - 1]!))).toBe(true);
    expect(w.fake.sends()[0]!.argv).toContain(ids[2]!);
    for (const id of ids) expect((await message(server, sent.thread_id, id)).delivery).toMatchObject({ session: A });
  });

  // Settings says waiting answers go in "within 10 minutes" of starting Paseo: no wait between two tries is longer.
  const WAITS_S = [30, 60, 120, 240, 480, 600, 600, 600];

  for (const [index, seconds] of WAITS_S.entries()) {
    test(`Paseo started just after failed try ${index + 1}: the answer goes at the next try, ${seconds} s later, once`, async () => {
      const w = await world();
      const server = await w.start();
      const sent = await ask(w, server, A, "Ship the worker today?");
      w.fake.daemon(false);
      const answer = await reply(server, sent.message_id, "Yes.");
      await sends(w, 1);
      await settle(server);
      for (const earlier of WAITS_S.slice(0, index)) {
        w.clock.advance(earlier * 1000);
        await settle(server);
      }
      expect(w.fake.sends()).toHaveLength(index + 1);

      w.fake.daemon(true);
      w.clock.advance((seconds - 1) * 1000);
      await settle(server);
      expect(w.fake.sends()).toHaveLength(index + 1);
      w.clock.advance(1000);
      await settle(server);
      expect(w.fake.turns()).toHaveLength(1);
      w.clock.advance(600_000);
      await settle(server);
      expect(w.fake.sends()).toHaveLength(index + 2);
      expect((await message(server, sent.thread_id, answer)).delivery).toMatchObject({ session: A });
    });
  }

  const inOrder = (text: string, words: string[]) => words.map((word) => text.indexOf(word)).every((at, index, all) => at >= 0 && (index === 0 || at > all[index - 1]!));

  for (const how of ["Paseo starts", "a new Inbox finds Paseo running"] as const) {
    test(`three answers waiting for one agent all go, in their order and once, when ${how}`, async () => {
      const w = await world();
      let server = await w.start();
      const sent = await ask(w, server, A, "Ship the worker today?");
      w.fake.daemon(false);
      const ids = [await reply(server, sent.message_id, "First.")];
      await sends(w, 1);
      await settle(server);
      ids.push(await reply(server, sent.message_id, "Second."), await reply(server, sent.message_id, "Third."));
      await settle(server);
      expect(w.fake.turns()).toEqual([]);

      if (how === "Paseo starts") {
        w.fake.daemon(true);
        w.clock.advance(30_000);
      } else {
        server.stop();
        w.fake.daemon(true);
        server = await w.start();
      }
      await settle(server);
      expect(w.fake.turns()).toHaveLength(1);
      w.clock.advance(600_000);
      await settle(server);
      expect(w.fake.turns()).toHaveLength(1);
      expect(inOrder(w.fake.turns()[0]!.text, ["First.", "Second.", "Third."])).toBe(true);
      for (const id of ids) expect((await message(server, sent.thread_id, id)).delivery).toMatchObject({ session: A });
    });
  }

  test("no `paseo` for the first two tries, then it is there: the answer goes at the next try, once", async () => {
    const w = await world();
    const server = await w.start();
    const sent = await ask(w, server, A, "Ship the worker today?");
    renameSync(w.fake.program, `${w.fake.program}.gone`);
    const answer = await reply(server, sent.message_id, "Yes.");
    await settle(server);
    w.clock.advance(30_000);
    await settle(server);

    renameSync(`${w.fake.program}.gone`, w.fake.program);
    w.clock.advance(59_000);
    await settle(server);
    expect(w.fake.sends()).toEqual([]);
    w.clock.advance(1000);
    await settle(server);
    expect(w.fake.turns()).toHaveLength(1);
    w.clock.advance(600_000);
    await settle(server);
    expect(w.fake.turns()).toHaveLength(1);
    expect((await message(server, sent.thread_id, answer)).delivery).toMatchObject({ session: A });
  });

  test("a Codex agent in Paseo gets it through paseo alone: no codex queue, and no Codex status for its session", async () => {
    const w = await world();
    const server = await w.start();
    const sent = await ask(w, server, A, "Ship the worker today?", { name: "Codex", meta: { threadId: THREAD } });
    await reply(server, sent.message_id, "Yes.");
    await sends(w, 1);
    await settle(server);
    await server.codexWake.sweep();
    expect(w.fake.turns()).toHaveLength(1);
    expect(w.codexCalls().filter((call) => call.startsWith("queue"))).toEqual([]);
    expect(server.codexWake.status(A)).toBeNull();
  });

  test("a new agent's first question is stored as one its reply wakes, and the send says the reply comes by itself", async () => {
    const w = await world();
    const server = await w.start();
    const sent = await ask(w, server, A, "Ship the worker today?");
    expect((await message(server, sent.thread_id, sent.message_id)).wakes).toBe(true);
    expect(sent.text).toContain(INBOX_REPLY_ARRIVES_TEXT);
  });
});

describe("a send whose result is unknown", () => {
  /** Ask, answer, and wait for the first send and its 30 seconds to begin. */
  async function unknownOnce(w: World, server: InboxServer, first: FakePaseoReply = "error") {
    const sent = await ask(w, server, A, "Ship the worker today?");
    w.fake.reply(first);
    const answer = await reply(server, sent.message_id, "Yes.");
    await until(() => w.fake.sends().length === 1 && w.clock.waiting().includes(30_000));
    return { sent, answer };
  }

  test.each([["an unknown error", "error", 10_000], ["no answer in time", "hang", HANG_LIMIT_MS], ["a failure after Paseo took it", "taken-then-failed", 10_000]] as const)(
    "%s: sent once more 30 seconds later with the same ID and text, and recorded as delivered once",
    async (_name, first, timeoutMs) => {
      const w = await world();
      const server = await w.start(timeoutMs);
      const { sent, answer } = await unknownOnce(w, server, first);
      w.clock.advance(29_999);
      await Bun.sleep(200);
      expect(w.fake.sends()).toHaveLength(1);
      w.clock.advance(1);
      await sends(w, 2);
      await settle(server);
      const [one, two] = w.fake.sends();
      expect(w.fake.sends()).toHaveLength(2);
      expect({ agent: two!.agent, argv: two!.argv.filter((arg) => arg !== two!.file!.path), text: two!.file!.text }).toEqual({ agent: one!.agent, argv: one!.argv.filter((arg) => arg !== one!.file!.path), text: one!.file!.text });
      expect(two!.previousAlive).toBe(false);
      expect(w.fake.turns()).toHaveLength(1);
      expect((await message(server, sent.thread_id, answer)).delivery).toMatchObject({ session: A });
    },
  );

  test.each(["AGENT_ARCHIVED", "AGENT_NOT_FOUND", "DAEMON_NOT_RUNNING", "HOST_UPDATE_REQUIRED", "unknown-option", "error", "hang"] as const)(
    "then %s: two calls, never a third, and saved rather than delivered",
    async (second) => {
      const w = await world();
      const server = await w.start(second === "hang" ? HANG_LIMIT_MS : undefined);
      const sent = await ask(w, server, A, "Ship the worker today?");
      w.fake.reply("error", second);
      const answer = await reply(server, sent.message_id, "Yes.");
      await until(() => w.fake.sends().length === 1 && w.clock.waiting().includes(30_000));
      w.clock.advance(30_000);
      await until(() => w.fake.sends().length === 2 && liveAgentRunCount() === 0);
      await settle(server);
      for (let minute = 0; minute < 60; minute++) w.clock.advance(60_000);
      await settle(server);
      server.stop();
      const again = await w.start();
      await settle(again);
      expect(w.fake.sends()).toHaveLength(2);
      expect((await message(again, sent.thread_id, answer)).delivery ?? null).toBeNull();
      expect(again.paseoWake.uncertain(A, answer)).toBe(true);
      expect(await row(again, sent.thread_id)).toEqual({ state: "saved", reason: "reads" });
    },
  );

  test("then the agent is archived and back again: still two calls", async () => {
    const w = await world();
    const server = await w.start();
    const sent = await ask(w, server, A, "Ship the worker today?");
    w.fake.reply("error", "error");
    await reply(server, sent.message_id, "Yes.");
    await until(() => w.fake.sends().length === 1 && w.clock.waiting().includes(30_000));
    w.clock.advance(30_000);
    await sends(w, 2);
    w.fake.agent(A, "archived");
    w.clock.advance(60_000);
    await settle(server);
    w.fake.agent(A, null);
    await ask(w, server, A, "Still here.");
    w.clock.advance(60_000);
    await settle(server);
    expect(w.fake.sends()).toHaveLength(2);
  });

  test("the Inbox stops in the 30 seconds: no second call, also after it starts again", async () => {
    const w = await world();
    const server = await w.start();
    const { sent, answer } = await unknownOnce(w, server);
    server.stop();
    w.clock.advance(30_000);
    await Bun.sleep(100);
    const again = await w.start();
    await settle(again);
    expect(w.fake.sends()).toHaveLength(1);
    expect((await message(again, sent.thread_id, answer)).delivery ?? null).toBeNull();
    expect(await row(again, sent.thread_id)).toEqual({ state: "saved", reason: "reads" });
  });

  test("the agent's Inbox is switched off in the 30 seconds: no second call", async () => {
    const w = await world();
    const server = await w.start();
    const { sent, answer } = await unknownOnce(w, server);
    await inboxSwitch(w, server, A, true);
    w.clock.advance(30_000);
    await settle(server);
    await inboxSwitch(w, server, A, false);
    await settle(server);
    expect(w.fake.sends()).toHaveLength(1);
    expect(server.paseoWake.uncertain(A, answer)).toBe(true);
    expect((await message(server, sent.thread_id, answer)).delivery ?? null).toBeNull();
  });

  test("a later answer to the same agent waits for the repeat; another agent's goes at once", async () => {
    const w = await world();
    const server = await w.start();
    const other = await ask(w, server, B, "And the old column?");
    const { sent } = await unknownOnce(w, server);
    await reply(server, sent.message_id, "One more thing.");
    await reply(server, other.message_id, "Keep it.");
    await until(() => w.fake.sends().length === 2 && liveAgentRunCount() === 0);
    await settle(server);
    expect(w.fake.sends().map((call) => call.agent)).toEqual([A, B]);
    w.clock.advance(30_000);
    await sends(w, 4);
    await settle(server);
    expect(w.fake.sends().map((call) => call.agent)).toEqual([A, B, A, A]);
    expect(w.fake.turns().filter((turn) => turn.agent === A).map((turn) => turn.text.includes("One more thing."))).toEqual([false, true]);
  });
});
