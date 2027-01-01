import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { createFakePaseo, type FakePaseo, type FakePaseoReply } from "../../tests/helpers/fake-paseo";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { findPaseo, inspectPaseoAgent, sendToPaseo, type PaseoSendResult } from "./inbox-paseo";

const AGENT = "7c1e4b0a-2f9d-4a6b-8c3e-5d1f7a9b2c4e";

const fakes: FakePaseo[] = [];
afterEach(() => {
  for (const fake of fakes.splice(0)) fake.remove();
});
const paseo = () => {
  const fake = createFakePaseo();
  fakes.push(fake);
  return fake;
};

/** An Inbox's environment as it can be: started by an agent, so with that agent's variables. */
const environmentOf = (fake: FakePaseo | null) =>
  createAgentEnvironmentFor({
    platform: "darwin",
    homeDir: "/home/someone",
    env: {
      HOME: "/home/someone",
      USER: "someone",
      LOGNAME: "someone",
      TMPDIR: "/tmp",
      LANG: "vi_VN.UTF-8",
      PATH: `${fake ? `${fake.bin}:` : ""}/usr/bin:/bin`,
      PASEO_AGENT_ID: "0000aaaa-2f9d-4a6b-8c3e-5d1f7a9b2c4e",
      PASEO_HOME: "/home/someone/.paseo",
      CLAUDECODE: "1",
      CODEX_THREAD_ID: "019a7d3e-5c1b-7f20-9b8e-2d4c6a8e0f13",
      SECRET_TOKEN: "never",
    },
  });

const send = (fake: FakePaseo, text: string, timeoutMs = 10_000) => sendToPaseo({ environment: environmentOf(fake), program: fake.program, agent: AGENT, messageId: "msg_01", text, timeoutMs });

describe("the paseo program", () => {
  test("the one on PATH, else the app's own; none is none", () => {
    const fake = paseo();
    const app = paseo();
    expect(findPaseo(environmentOf(fake), app.program)).toBe(fake.program);
    expect(findPaseo(environmentOf(null), app.program)).toBe(app.program);
    expect(findPaseo(environmentOf(null), `${app.program}-missing`)).toBeNull();
    expect(findPaseo(environmentOf(null), null)).toBeNull();
  });
});

describe("paseo send", () => {
  test("queues behind the running turn, refuses an archived agent, names the message, and passes the text in a private file that is gone after", async () => {
    const fake = paseo();
    expect((await send(fake, "Ship it.")).result).toBe("taken");
    const [call] = fake.sends();
    const file = call!.file!.path;
    expect(call!.argv).toEqual(["send", "--no-wait", "--behavior", "queue", "--no-unarchive", "--message-id", "msg_01", "--prompt-file", file, "--json", AGENT]);
    expect(call!.file!.mode).toBe(0o600);
    expect(existsSync(file)).toBe(false);
    // No PASEO_*, CLAUDE* or CODEX*, and nothing else of the Inbox's own: the message reads as the person's.
    expect(Object.keys(call!.env).filter((key) => key !== "__CF_USER_TEXT_ENCODING").sort()).toEqual(["HOME", "LANG", "LOGNAME", "PATH", "TMPDIR", "USER"]);
  });

  test("a long answer with Vietnamese text, quotes and line breaks arrives byte for byte", async () => {
    const fake = paseo();
    const text = `Đồng ý, "triển khai" đi.\n'Nhớ' sao lưu $HOME \\ \`trước\`.\r\n${"Tiếng Việt có dấu: ắ ề ộ ữ. ".repeat(5000)}\n`;
    expect(Buffer.byteLength(text)).toBeGreaterThan(100_000);
    await send(fake, text);
    expect(fake.sends()[0]!.file!.text).toBe(text);
    expect(fake.turns()[0]!.text).toBe(text);
  });

  test("each answer of the CLI is one result", async () => {
    const results: [FakePaseoReply, PaseoSendResult][] = [
      ["ok", "taken"],
      ["AGENT_ARCHIVED", "archived"],
      ["AGENT_NOT_FOUND", "not_found"],
      ["DAEMON_NOT_RUNNING", "no_daemon"],
      ["HOST_UPDATE_REQUIRED", "too_old"],
      ["unknown-option", "too_old"],
      ["error", "unknown"],
      ["hang", "unknown"],
    ];
    const got: [FakePaseoReply, PaseoSendResult][] = [];
    for (const [reply] of results) {
      const fake = paseo();
      fake.reply(reply);
      got.push([reply, (await send(fake, "Yes.", reply === "hang" ? 5_000 : 10_000)).result]);
      expect(fake.sends()).toHaveLength(1);
      expect(fake.sends()[0]!.argv).toContain("--no-unarchive");
    }
    expect(got).toEqual(results);
  }, 30_000);

  test("inspect says whether the agent can be sent to", async () => {
    const fake = paseo();
    const inspect = () => inspectPaseoAgent({ environment: environmentOf(fake), program: fake.program, agent: AGENT, timeoutMs: 10_000 });
    expect(await inspect()).toBe("here");
    fake.agent(AGENT, "archived");
    expect(await inspect()).toBe("away");
    fake.agent(AGENT, "gone");
    expect(await inspect()).toBe("away");
    fake.agent(AGENT, null);
    fake.daemon(false);
    expect(await inspect()).toBe("unknown");
    expect(fake.calls()[0]!.argv).toEqual(["inspect", AGENT, "--json"]);
  });
});
