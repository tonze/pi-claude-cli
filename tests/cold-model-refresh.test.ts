import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  InMemoryCredentialStore,
  createModels,
  InMemoryModelsStore,
  type Provider,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vite-plus/test";
import extension from "../index.ts";

const id = "pi-claude-cli";
function register(models: ReturnType<typeof createModels>) {
  extension({
    registerProvider: (p: Provider) => models.setProvider(p),
    on: vi.fn(),
    registerCommand: vi.fn(),
  } as unknown as ExtensionAPI);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

it("does not merge another SDK call's settings while an authorized call is paused", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pcc-auth-interleave-"));
  try {
    const file = join(dir, "rules.json");
    const seen = join(dir, "worker-env.json");
    await writeFile(file, JSON.stringify({ default: "/config/b", directories: {} }));
    vi.stubEnv("PI_CLAUDE_CLI_COMMAND", resolve(__dirname, "e2e/claude-stub.cjs"));
    vi.stubEnv("PI_CLAUDE_CLI_ACCOUNTS_FILE", undefined);
    vi.stubEnv("PI_CLAUDE_CLI_TRACE", "off");
    vi.stubEnv("CLAUDE_STUB_ENV_FILE", seen);
    vi.stubEnv("XDG_STATE_HOME", dir);
    const models = createModels();
    register(models);
    const a = await models.completeSimple(
      models.getModels(id)[0],
      { messages: [{ role: "user", content: "hello", timestamp: Date.now() }] },
      {
        env: { PI_CLAUDE_CLI_CONFIG_DIR: "/config/a" },
        transformHeaders: async (headers) => {
          await models.getAuth(id, { env: { PI_CLAUDE_CLI_ACCOUNTS_FILE: file } });
          return headers;
        },
      },
    );
    expect(a.stopReason).toBe("stop");
    expect(JSON.parse(await readFile(seen, "utf8")).configDir).toBe("/config/a");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("a cold SDK request honors shell routing and provider-scoped trace settings together", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pcc-cold-settings-"));
  try {
    const seen = join(dir, "worker-env.json"),
      file = join(dir, "rules.json"),
      trace = join(dir, "forbidden.ndjson");
    await writeFile(file, JSON.stringify({ default: "/selected", directories: {} }));
    vi.stubEnv("CLAUDE_CONFIG_DIR", "/inherited");
    vi.stubEnv("PI_CLAUDE_CLI_COMMAND", resolve(__dirname, "e2e/claude-stub.cjs"));
    vi.stubEnv("PI_CLAUDE_CLI_ACCOUNTS_FILE", file);
    vi.stubEnv("PI_CLAUDE_CLI_TRACE", trace);
    vi.stubEnv("CLAUDE_STUB_ENV_FILE", seen);
    vi.stubEnv("XDG_STATE_HOME", dir);
    const models = createModels({
      authContext: {
        env: async (name) =>
          name === "PI_CLAUDE_CLI_COMMAND"
            ? resolve(__dirname, "e2e/claude-stub.cjs")
            : name === "PI_CLAUDE_CLI_TRACE"
              ? "off"
              : undefined,
        fileExists: async () => false,
      },
    });
    register(models);
    const a = await models.completeSimple(models.getModels(id)[0], {
      messages: [{ role: "user", content: "hello", timestamp: Date.now() }],
    });
    expect(a.stopReason).toBe("stop");
    expect(JSON.parse(await readFile(seen, "utf8")).configDir).toBe("/selected");
    await expect(readFile(trace)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("does not restore the default login's list before Pi resolves provider settings", async () => {
  for (const name of [
    "PI_CLAUDE_CLI_COMMAND",
    "PI_CLAUDE_CLI_CONFIG_DIR",
    "PI_CLAUDE_CLI_ACCOUNTS_FILE",
    "CLAUDE_CONFIG_DIR",
  ])
    vi.stubEnv(name, undefined);
  const modelsStore = new InMemoryModelsStore();
  const resolveEnv = vi.fn(async (name: string) =>
    name === "PI_CLAUDE_CLI_ACCOUNTS_FILE" ? "/only-known-to-auth/rules.json" : undefined,
  );
  const models = createModels({
    modelsStore,
    authContext: { env: resolveEnv, fileExists: async () => false },
  });
  register(models);
  const builtin = models.getModels(id);
  expect(builtin.length).toBeGreaterThan(1);
  await modelsStore.write(id, {
    models: [builtin[0]],
    checkedAt: Date.now(),
    etag: `claude-code/9.9.9@${createHash("sha256").update("default").digest("hex")}`,
  });
  const result = await models.refresh({ providers: [id], allowNetwork: false });
  expect(result.errors.size).toBe(0);
  expect(resolveEnv).not.toHaveBeenCalled();
  expect(models.getModels(id).map((model) => model.id)).toEqual(builtin.map((model) => model.id));
});

it("honours stored credential settings and drops the published list on an account change", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pcc-catalog-"));
  try {
    const file = join(dir, "rules.json");
    const command = resolve(__dirname, "../tests/e2e/claude-stub.cjs");
    vi.stubEnv("PI_CLAUDE_CLI_COMMAND", command);
    vi.stubEnv("PI_CLAUDE_CLI_ACCOUNTS_FILE", undefined);
    vi.stubEnv("XDG_STATE_HOME", dir);
    vi.stubEnv("PI_CLAUDE_CLI_TRACE", "off");
    vi.stubEnv("CLAUDE_STUB_MODELS", JSON.stringify([{ value: "claude-fixture-only" }]));
    const credentials = new InMemoryCredentialStore();
    await credentials.modify(id, async () => ({
      type: "api_key",
      env: { PI_CLAUDE_CLI_ACCOUNTS_FILE: file },
    }));
    const models = createModels({ credentials });
    register(models);
    expect((await models.getAuth(id))?.env?.PI_CLAUDE_CLI_ACCOUNTS_FILE).toBe(file);
    await expect(models.checkAuth(id)).rejects.toThrow();
    await writeFile(file, JSON.stringify({ default: null, directories: {} }));
    const refresh = await models.refresh({ providers: [id] });
    expect(refresh.errors.size).toBe(0);
    expect(models.getModels(id).map((model) => model.id)).toEqual(["claude-fixture-only"]);
    await writeFile(file, JSON.stringify({ default: dir, directories: {} }));
    const available = await models.getAvailable(id);
    expect(available.length).toBeGreaterThan(1);
    expect(available.map((model) => model.id)).not.toContain("claude-fixture-only");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
