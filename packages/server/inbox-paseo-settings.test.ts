/**
 * The Settings check of Paseo, with a fake `paseo` that really runs
 * (tests/helpers/fake-paseo.ts) and a scratch home. Never the person's Paseo.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePaseo, type FakePaseo } from "../../tests/helpers/fake-paseo";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { createAgentEnvironmentFor, liveAgentRunCount, type AgentEnvironment } from "./inbox-agents";
import { paseoSettingsStatus } from "./inbox-paseo-settings";

realProcessTimeout();

const fakes: FakePaseo[] = [];
const roots: string[] = [];
afterEach(async () => {
  for (let waited = 0; liveAgentRunCount() > 0 && waited < 15_000; waited += 20) await Bun.sleep(20);
  for (const fake of fakes.splice(0)) fake.remove();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fakePaseo(): FakePaseo {
  const fake = createFakePaseo();
  fakes.push(fake);
  return fake;
}

/** A scratch home, and `paseo` on PATH only when a fake is given. */
function environmentOf(fake: FakePaseo | null, extra: Record<string, string> = {}, home?: string): AgentEnvironment {
  if (!home) {
    home = realpathSync(mkdtempSync(join(tmpdir(), "paseo-settings-")));
    roots.push(home);
  }
  return createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: [...(fake ? [fake.bin] : []), "/usr/bin", "/bin"].join(":"), ...extra } });
}

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The limit for a `paseo` that hangs: long enough for the fake to start and record its call on a busy machine. */
const HANG_LIMIT_MS = 5_000;

describe("what Settings says of Paseo", () => {
  test("a Paseo new enough and running is connected", async () => {
    expect(await paseoSettingsStatus(environmentOf(fakePaseo()), null)).toEqual({ state: "connected" });
  });

  test("new enough and stopped is not running", async () => {
    const fake = fakePaseo();
    fake.daemon(false);
    expect(await paseoSettingsStatus(environmentOf(fake), null)).toEqual({ state: "not_running" });
  });

  test("a help without the two options is too old, with the program as the page shows paths, running or not", async () => {
    const fake = fakePaseo();
    fake.checks({ help: "old" });
    fake.daemon(false);
    const home = realpathSync(fake.root);
    const environment = environmentOf(null, { PATH: `${join(home, "bin")}:/usr/bin:/bin` }, home);
    expect(await paseoSettingsStatus(environment, null)).toEqual({ state: "too_old", path: "~/bin/paseo" });
  });

  test("no program on PATH and none in the app is not found", async () => {
    expect(await paseoSettingsStatus(environmentOf(null), null)).toEqual({ state: "not_found" });
  });

  for (const [what, answers] of [
    ["the help fails", { help: "fails" }],
    ["the status fails", { status: "fails" }],
    ["the status is not JSON", { status: "not-json" }],
    ["Paseo runs and wants a password", { status: "auth_required" }],
  ] as const) {
    test(`${what}: unknown, never connected and never not running`, async () => {
      const fake = fakePaseo();
      fake.checks(answers);
      expect(await paseoSettingsStatus(environmentOf(fake), null)).toEqual({ state: "unknown" });
    });
  }

  for (const [what, answers] of [
    ["help", { help: "hangs" }],
    ["status", { status: "hangs" }],
  ] as const) {
    test(`a ${what} that hangs is unknown at the limit, and the program is ended`, async () => {
      const fake = fakePaseo();
      fake.checks(answers);
      expect(await paseoSettingsStatus(environmentOf(fake), null, HANG_LIMIT_MS)).toEqual({ state: "unknown" });
      const last = fake.calls().at(-1)!;
      for (let waited = 0; running(last.pid) && waited < 5_000; waited += 20) await Bun.sleep(20);
      expect(running(last.pid)).toBe(false);
    });
  }

  test("the limit holds for both runs together", async () => {
    const fake = fakePaseo();
    fake.checks({ status: "hangs" });
    const real = environmentOf(fake);
    // The first run takes 4 of the 6 seconds.
    const slow: AgentEnvironment = {
      ...real,
      run: async (argv, options) => {
        if (argv.includes("--help")) await Bun.sleep(4_000);
        return real.run(argv, options);
      },
    };
    const started = Date.now();
    expect(await paseoSettingsStatus(slow, null, 6_000)).toEqual({ state: "unknown" });
    // With 6 s for each run it would take 10 s.
    expect(Date.now() - started).toBeLessThan(8_500);
  });

  test("checks the program that a send uses: `paseo` on PATH first, else the app's own", async () => {
    const onPath = fakePaseo();
    const app = fakePaseo();
    app.checks({ help: "old" });
    expect(await paseoSettingsStatus(environmentOf(onPath), app.program)).toEqual({ state: "connected" });
    expect(app.calls()).toEqual([]);
    expect(await paseoSettingsStatus(environmentOf(null), app.program)).toEqual({ state: "too_old", path: app.program });
  });

  test("a test run with a home that is not a scratch one starts no program", async () => {
    const fake = fakePaseo();
    const environment = createAgentEnvironmentFor({ platform: process.platform, homeDir: "/nonexistent-home", env: { HOME: "/nonexistent-home", PATH: fake.bin, PLANNOTATOR_TEST_SANDBOX: "1" } });
    expect(await paseoSettingsStatus(environment, fake.program)).toEqual({ state: "not_found" });
    expect(fake.calls()).toEqual([]);
  });

  test("gives the program no agent's variables, and writes nothing", async () => {
    const fake = fakePaseo();
    const environment = environmentOf(fake, { PASEO_AGENT_ID: "7c1e4b0a-2f9d-4a6b-8c3e-5d1f7a9b2c4e", CLAUDECODE: "1", CODEX_HOME: "/nonexistent-codex" });
    const home = environment.homeDir;
    const data = join(home, ".plannotator");
    mkdirSync(data);
    writeFileSync(join(data, "config.json"), "{}");
    chmodSync(join(data, "config.json"), 0o600);
    // Not `Library`: the fake is a Bun script, and Bun caches it there by itself.
    const files = () => (readdirSync(home, { recursive: true }) as string[]).filter((name) => !name.startsWith("Library")).sort().map((name) => {
      const at = join(home, name);
      return statSync(at).isDirectory() ? name : `${name} ${statSync(at).mtimeMs} ${readFileSync(at, "utf8")}`;
    });
    const before = files();
    expect(await paseoSettingsStatus(environment, null)).toEqual({ state: "connected" });
    expect(files()).toEqual(before);
    expect(fake.calls().map((call) => call.command)).toEqual(["help", "daemon"]);
    for (const call of fake.calls()) {
      expect(Object.keys(call.env).filter((key) => ["PASEO_AGENT_ID", "CLAUDECODE", "CODEX_HOME"].includes(key))).toEqual([]);
    }
  });
});
