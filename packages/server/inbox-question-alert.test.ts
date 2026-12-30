/**
 * A question stays until the person answers, and its alert comes at once: on a running Inbox with a paired phone on a
 * fake relay, and on two linked Inboxes. No network beyond loopback.
 *
 * What regresses if this fails: an agent is told to act and take its question back; a question is counted or rings
 * late; an alert an older version was still holding is lost at the update, or rings at every start.
 */
import { afterEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { decryptWithKey, deriveRelayKeys } from "@plannotator/core/crypto";
import { INBOX_BRIDGE_EVENT_PATH } from "@plannotator/shared/inbox/connection";
import { InboxDevices } from "@plannotator/shared/inbox/devices";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { holdAsAnOlderVersionDid } from "../../tests/helpers/held-message";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer, type InboxServer } from "./inbox";
import { INBOX_OUTBOX_DIR, type OutboxEntry } from "./inbox-outbox";
import { createInboxRelay } from "./inbox-relay";

realProcessTimeout();

type Json = Record<string, any>;
const PHONE = "dev_01M4H6G73M9H3Z32T859E72DPY";
/** Words that tell an agent to act on its recommendation and take the question back. */
const TOLD_TO_ACT = /take the question back|do it now|you already know what you would do|you recommend "/i;
const QUESTION = (prompt: string) => `:::question\n${prompt}\n\n- [ ] Keep them\n- [ ] Archive them\n\nRecommended: Archive them\n:::`;
const AGENT = { kind: "agent" as const, host: "codex", session: "ses_a", name: null };

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run();
});

/** An Inbox a test starts is on a relay that is not the tests' closed one, as a person's is; restored after. */
function onRelay(url: string): void {
  const was = process.env.PLANNOTATOR_RELAY_URL;
  process.env.PLANNOTATOR_RELAY_URL = url;
  cleanup.push(() => {
    if (was === undefined) delete process.env.PLANNOTATOR_RELAY_URL;
    else process.env.PLANNOTATOR_RELAY_URL = was;
  });
}

function scratch(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-question-alert-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** A fake relay, and a phone paired with the Inbox of `dataDir` through it. */
async function phone(dataDir: string) {
  const pushes: { ciphertext: string }[] = [];
  const relay = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req, server) {
      const path = new URL(req.url).pathname;
      if (path.endsWith("/socket")) return server.upgrade(req) ? undefined : new Response(null, { status: 400 });
      if (req.method === "POST" && path === "/v1/mailboxes") return Response.json({ mailbox_id: "mbx_test" }, { status: 201 });
      if (req.method === "POST" && path.endsWith("/push")) {
        pushes.push((await req.json()) as { ciphertext: string });
        return Response.json({});
      }
      return req.method === "PUT" ? Response.json({}) : new Response("not here", { status: 404 });
    },
    websocket: {
      open(ws) {
        ws.send(JSON.stringify({ type: "hello", version: "1.1", devices: [{ device_id: PHONE, cursor: 0, carriage: true, apns: true, fcm: false, topic: true }] }));
      },
      message() {},
    },
  });
  cleanup.push(() => relay.stop(true));
  const url = `http://127.0.0.1:${relay.port}`;
  onRelay(url);
  const store = InboxStore.open(dataDir);
  const devices = InboxDevices.open(dataDir);
  const secret = randomBytes(32).toString("base64url");
  const device = devices.add({ id: PHONE, name: "Phone", platform: "ios", token: "tok_x", secret, at: new Date().toISOString() });
  const pairing = createInboxRelay({ dataDir, store, devices, payload: () => ({}), apply: async () => new Response(null, { status: 404 }), url, rows: () => store.listRows() });
  expect(await pairing.paired(device)).not.toBeNull();
  pairing.stop();
  const keys = await deriveRelayKeys(secret, device.id);
  /** The questions the phone was pushed, by prompt; a push with none says null. */
  const pushed = () => Promise.all(pushes.map(async (push) => (JSON.parse(await decryptWithKey(push.ciphertext, keys.key)) as Json).question?.prompt ?? null));
  return { pushed };
}

/** `phones`: on for the tests that pair one. */
async function start(dataDir: string, phones = true): Promise<InboxServer> {
  const server = await startInboxServer({ dataDir, phones, htmlContent: "<!doctype html><title>Inbox</title>", tailscale: () => ({ status: 1, stdout: "", stderr: "" }) });
  cleanup.push(() => server.stop());
  return server;
}

const at = (server: InboxServer) => `http://127.0.0.1:${server.port}`;
/** What a window that was open all along rings for: first messages and open questions. */
async function heard(server: InboxServer, cursor: number): Promise<string[]> {
  const text = await (await fetch(`${at(server)}/api/inbox/events?once=1&cursor=${cursor}`)).text();
  const records = [...text.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]!) as Json);
  return records.flatMap((r) => (r.kind === "message" && r.first ? [r.message.id as string] : r.kind === "question" && r.question.state === "open" ? [`${r.question.message_id}/${r.question.key}`] : []));
}
const decisions = async (server: InboxServer) => (((await (await fetch(`${at(server)}/api/inbox/decisions`)).json()) as Json).decisions as Json[]).map((d) => d.question.prompt as string);

async function agent(server: InboxServer, project: string, session: string) {
  const client = new Client({ name: "codex-mcp-client", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${at(server)}/mcp`)));
  cleanup.push(() => client.close().catch(() => {}));
  return async (args: Json) => {
    const result = await client.callTool({ name: "send_message", arguments: { project_path: project, agent_session: session, agent_host: "codex", ...args } });
    const text = (result.content as { text: string }[]).map((part) => part.text).join("\n");
    expect(result.isError ? text : null).toBeNull();
    return { text, id: String((result.structuredContent as Json).message_id) };
  };
}

test("a question its agent recommends a choice on goes out as it is: no word to act on it, and it counts, rings and pushes at once", async () => {
  const root = scratch();
  const dataDir = join(root, "data");
  const project = join(root, "shop");
  mkdirSync(project, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const { pushed } = await phone(dataDir);
  const server = await start(dataDir);
  const send = await agent(server, project, "ses_a");
  const before = server.store.cursor();

  const asked = await send({ body: QUESTION("Archive the old customers?") });
  const key = `${asked.id}/${server.store.questionsOf(asked.id)[0]!.key}`;
  expect(asked.text).not.toMatch(TOLD_TO_ACT);
  expect(server.store.message(asked.id)!.alert_held_until).toBeUndefined();
  expect(await decisions(server)).toEqual(["Archive the old customers?"]);
  expect(await heard(server, before)).toEqual([asked.id, key]);
  await waitFor("the push", async () => (await pushed()).length > 0, 5_000);
  expect(await pushed()).toEqual(["Archive the old customers?"]);

  // Taking it back with `supersedes` still closes it, and the phone that had it hears.
  await send({ body: "I archived them.", reply_to: asked.id, supersedes: [key] });
  expect(server.store.questionsOf(asked.id)[0]!.state).toBe("superseded");
  await waitFor("the replacing push", async () => (await pushed()).length > 1, 5_000);
  expect(await pushed()).toEqual(["Archive the old customers?", null]);
});

/** Questions the older version was holding when it stopped: one as asked, one its agent had taken back. */
async function leftByAnOlderVersion(root: string) {
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  const phoneThere = await phone(dataDir);
  const older = InboxStore.open(dataDir);
  const project = older.ensureProject({ name: "shop", root: join(root, "shop") });
  const cursor = older.cursor();
  const kept = older.sendMessage({ project_id: project.id, author: AGENT, body: QUESTION("Archive the old customers?") }).message;
  const gone = older.sendMessage({ project_id: project.id, author: AGENT, body: QUESTION("Archive the old bookings?") }).message;
  older.sendMessage({ project_id: project.id, author: AGENT, body: "I archived them.", reply_to: gone.id, supersedes: [`${gone.id}/${older.questionsOf(gone.id)[0]!.key}`] });
  for (const message of [kept, gone]) holdAsAnOlderVersionDid(dataDir, message.id);
  return { ...phoneThere, dataDir, older, project, cursor, kept, gone };
}

test("an alert an older version was holding goes once, at the start; one whose question was taken back never does", async () => {
  const { dataDir, cursor, kept, gone, pushed } = await leftByAnOlderVersion(scratch());
  const server = await start(dataDir);
  expect(server.store.heldAlerts()).toEqual([]);
  const key = `${kept.id}/${server.store.questionsOf(kept.id)[0]!.key}`;
  const rung = await heard(server, cursor);
  expect(rung.filter((one) => one === key)).toHaveLength(1);
  expect(rung.filter((one) => one.startsWith(`${gone.id}/`))).toEqual([]);
  expect(await decisions(server)).toEqual(["Archive the old customers?"]);
  await waitFor("the push", async () => (await pushed()).includes("Archive the old customers?"), 5_000);
  const after = server.store.cursor();
  server.stop();

  const again = await start(dataDir);
  await Bun.sleep(300);
  expect(await heard(again, after)).toEqual([]);
  const all = await pushed();
  expect(all.filter((prompt) => prompt === "Archive the old customers?")).toHaveLength(1);
  expect(all).not.toContain("Archive the old bookings?");
});

test("an alert that cannot be written stops neither the start nor the others, and goes at the next start", async () => {
  const root = scratch();
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  const older = InboxStore.open(dataDir);
  const [stuck, fine] = ["shop", "web"].map((name) => {
    const project = older.ensureProject({ name, root: join(root, name) });
    const message = older.sendMessage({ project_id: project.id, author: AGENT, body: QUESTION(`Archive the old ${name}?`) }).message;
    holdAsAnOlderVersionDid(dataDir, message.id);
    return { message, log: join(dataDir, "inbox", "projects", project.key, "messages.jsonl") };
  });
  chmodSync(stuck!.log, 0o400);
  const server = await start(dataDir);
  expect([server.store.alertHeld(stuck!.message.id), server.store.alertHeld(fine!.message.id)]).toEqual([true, false]);
  server.stop();

  chmodSync(stuck!.log, 0o600);
  const again = await start(dataDir);
  expect(again.store.heldAlerts()).toEqual([]);
});

test("on linked computers: a question into a thread there alerts at once, and the end of the asker's turn tells that computer nothing", async () => {
  const root = scratch();
  onRelay("http://127.0.0.1:1");
  const linked = (name: string) => {
    mkdirSync(join(root, name), { recursive: true });
    writeFileSync(join(root, name, "config.json"), "{}");
    return start(join(root, name), false);
  };
  const studio = await linked("studio");
  const laptop = await linked("laptop");
  const post = (url: string, body: Json, headers: Record<string, string> = {}) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  /** What the laptop keeps to send the studio. */
  const outbox = () => {
    const dir = join(root, "laptop", "inbox", INBOX_OUTBOX_DIR);
    const lines = existsSync(dir) ? readdirSync(dir).flatMap((file) => readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean)) : [];
    return lines.map((line) => JSON.parse(line) as OutboxEntry);
  };
  // A write still on its way would write its answer into a folder the test is about to remove.
  cleanup.push(() =>
    waitFor("the writes to the studio are answered", () => [...new Map(outbox().map((entry) => [entry.key, entry.state])).values()].every((state) => state !== "queued" && state !== "sending"), 10_000).catch(() => {}),
  );
  const offered = (await (await post(`${at(laptop)}/api/inbox/machines/offer`, {})).json()) as Json;
  expect((await post(`${at(studio)}/api/inbox/machines/link`, { link: offered.link, address: at(laptop), back: at(studio) })).status).toBe(201);
  await waitFor("the laptop has the studio's list", async () => {
    const machines = ((await (await fetch(`${at(laptop)}/api/inbox/machines`)).json()) as Json).machines as Json[];
    return machines.some((m) => m.state === "online" && (m.marks as string[]).includes("tag-across"));
  }, 15_000);
  const there = studio.store.ensureProject({ name: "shop", root: "/work/shop" });
  const thread = studio.store.sendMessage({ project_id: there.id, author: { ...AGENT, session: "ses_studio" }, body: "The import is done." }).message;
  const project = join(root, "shop");
  mkdirSync(project, { recursive: true });

  const send = await agent(laptop, project, "ses_far");
  const asked = await send({ body: QUESTION("Archive the old bookings?"), reply_to: thread.id });
  expect(asked.text).not.toMatch(TOLD_TO_ACT);
  expect(studio.store.alertHeld(asked.id)).toBe(false);
  expect(await decisions(studio)).toEqual(["Archive the old bookings?"]);

  const turnEnd = await post(`${at(laptop)}${INBOX_BRIDGE_EVENT_PATH}`, { session: "ses_far", host: "codex", type: "state", busy: false }, { Authorization: `Bearer ${laptop.token}` });
  expect(turnEnd.status).toBe(200);
  await Bun.sleep(300);
  expect(outbox().filter((entry) => JSON.stringify(entry).includes("turn_ended"))).toEqual([]);
});
