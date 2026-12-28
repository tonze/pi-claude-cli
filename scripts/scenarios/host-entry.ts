/**
 * Scenario: the compiled host entry (`src/host.ts`), as a host that is not pi uses it.
 *
 * Builds the entry and drives the built file against the stub CLI. The runner sets a token, a
 * secret and every provider setting in this process's environment; the stub reports the variables
 * each of its launches got, so this checks that none came through, that the host's configuration
 * directory is the one used, and that a changed environment is not served by a warm process.
 */

import {
  type Api,
  type AssistantMessage,
  createAssistantMessageEventStream,
  type Message,
  type Model,
  type Tool,
} from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime";
import { Type } from "typebox";
import { Config, Data, Effect, FileSystem, Layer, Path, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { launchEnvironment } from "../../src/claude-cli.ts";
import { probeEnvironment } from "../../src/model-probe.ts";
import { nodeChildProcessSpawnerLayer, nodeFileSystemLayer } from "../../src/node-platform.ts";
import {
  type ClaudeInstallation,
  withoutSubscriptionOverrides,
} from "../../src/subscription-env.ts";

class HostEntryCheckFailed extends Data.TaggedError("HostEntryCheckFailed")<{
  readonly message: string;
}> {}

const check = (condition: boolean, message: string) =>
  condition ? Effect.void : Effect.fail(new HostEntryCheckFailed({ message }));

const decodeLaunch = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      pid: Schema.Number,
      args: Schema.Array(Schema.String),
      names: Schema.Array(Schema.String),
      configDir: Schema.NullOr(Schema.String),
    }),
  ),
);

/**
 * What a launch may add to the host's environment: not the variables it only removes, whose value is
 * undefined. macOS adds the last one itself.
 */
const OWN_VARIABLES = [
  ...Object.entries({
    ...probeEnvironment({
      XDG_STATE_HOME: undefined,
      PI_CLAUDE_CLI_COMMAND: "",
      CLAUDE_CONFIG_DIR: undefined,
    }),
    ...launchEnvironment(""),
  }).flatMap(([name, value]) => (value === undefined ? [] : [name])),
  "CLAUDE_CONFIG_DIR",
  "__CF_USER_TEXT_ENCODING",
];

const readTool: Tool = {
  name: "read",
  description: "Stub read tool",
  parameters: Type.Object({ path: Type.String() }),
};

const SESSION_ID = "host-session";

const isRunning = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const work = yield* Config.String("SCENARIO_TMP");
  const repoRoot = path.resolve(import.meta.dirname, "..", "..");

  const built = path.join(work, "dist");
  yield* spawner.string(
    ChildProcess.make(
      path.join(repoRoot, "node_modules", ".bin", "vp"),
      ["pack", "--out-dir", built],
      { cwd: repoRoot, extendEnv: true, stdin: "ignore" },
    ),
  );
  const file = path.join(built, "host.mjs");
  // A host evaluates the file as a script of its own: Node's modules are all it may load.
  const code = (yield* fs.readFileString(file))
    .split("\n")
    .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line));
  const refused = code.filter(
    (line) =>
      /\bimport(\.meta|\s*\()/.test(line) || (/^import\b/.test(line) && !/"node:\w+";$/.test(line)),
  );
  yield* check(refused.length === 0, `expected no such import, got ${refused.join("\n")}`);
  const host: typeof import("../../src/host.ts") = yield* Effect.promise(() => import(file));

  const launchesFile = path.join(work, "launches.jsonl");
  const installation: ClaudeInstallation = {
    command: "claude",
    configDir: "/account/a",
    environment: {
      PATH: process.env.PATH,
      HOME: work,
      CLAUDE_STUB_LAUNCHES_FILE: launchesFile,
      // Not even the host's own may move the CLI off the subscription.
      ANTHROPIC_AUTH_TOKEN: "scenario-must-not-leak",
    },
  };
  const launches = Effect.gen(function* () {
    const lines = (yield* fs.readFileString(launchesFile)).trim().split("\n");
    return yield* Effect.forEach(lines, (line) => decodeLaunch(line));
  });

  const version = yield* Effect.promise(() => host.installedVersion(installation, undefined));
  yield* check(
    version.kind === "supported" && version.version === "9.9.9",
    `expected the stub's version, got ${JSON.stringify(version)}`,
  );
  const catalogue = getBuiltinModels("anthropic");
  const models = yield* Effect.promise(() =>
    host.accountModels(installation, catalogue, undefined),
  );
  yield* check(
    models.some((model) => model.id === "claude-sonnet-5"),
    `expected the stub's models, got ${models.map((model) => model.id).join(",")}`,
  );

  const haiku = catalogue.find((model) => model.id === "claude-haiku-4-5");
  if (haiku === undefined)
    return yield* new HostEntryCheckFailed({ message: "pi-ai no longer lists claude-haiku-4-5" });
  const model: Model<Api> = { ...haiku, provider: "pi-claude-cli", api: "pi-claude-cli" };
  const runtime = host.startHostRuntime();
  const messages: Array<Message> = [];
  const say = (text: string, on: ClaudeInstallation) =>
    Effect.promise(async (): Promise<AssistantMessage> => {
      messages.push({ role: "user", content: text, timestamp: Date.now() });
      const stream = createAssistantMessageEventStream();
      runtime.request(
        stream,
        model,
        { systemPrompt: "You are a scenario.", tools: [readTool], messages: [...messages] },
        { sessionId: SESSION_ID, cwd: work, installation: on },
      );
      const answer = await stream.result();
      messages.push(answer);
      return answer;
    });
  /** Expect an answer, on the `processes`th process that serves model calls. */
  const expectAnswer = (on: ClaudeInstallation, processes: number) =>
    Effect.gen(function* () {
      const answer = yield* say("hello", on);
      yield* check(
        answer.stopReason === "stop",
        `expected an answer, got ${answer.stopReason}: ${answer.errorMessage}`,
      );
      const serving = (yield* launches).filter(({ args }) => args.includes("--session-id"));
      yield* check(
        serving.length === processes && serving.at(-1)?.configDir === (on.configDir ?? null),
        `expected process ${processes} on ${on.configDir}, got ${JSON.stringify(serving.map(({ configDir }) => configDir))}`,
      );
    });

  const calls = Effect.gen(function* () {
    yield* expectAnswer(installation, 1);
    // The same variables, built anew in another order: the warm process.
    const reordered = Object.fromEntries(Object.entries(installation.environment).reverse());
    yield* expectAnswer({ ...installation, environment: reordered }, 1);
    // One more variable: the warm process does not have it.
    const changed = { ...installation.environment, SCENARIO_HOST_VARIABLE: "1" };
    yield* expectAnswer({ ...installation, environment: changed }, 2);
    // The default directory, whatever this process or the host's environment says.
    const inherited = { ...changed, CLAUDE_CONFIG_DIR: "/account/b" };
    yield* expectAnswer({ ...installation, configDir: undefined, environment: inherited }, 3);
    const charged = yield* say("overage", installation);
    yield* check(
      charged.stopReason === "error" &&
        charged.errorMessage?.includes("billing") === true &&
        !charged.errorMessage.includes("PI_CLAUDE_CLI_"),
      `expected usage credits refused, got ${charged.stopReason}: ${charged.errorMessage}`,
    );
    // The host gives up on a tool call: nothing would answer the process that waits for it.
    const asked = yield* say("please tool:read", installation);
    const waiting = (yield* launches).at(-1)?.pid ?? 0;
    yield* check(
      asked.stopReason === "toolUse" && isRunning(waiting),
      `expected a process waiting for a tool result, got ${asked.stopReason}`,
    );
    yield* Effect.promise(() => runtime.retireSession("another-session"));
    yield* check(isRunning(waiting), "expected another session's process to be left alone");
    yield* Effect.promise(() => runtime.retireSession(SESSION_ID));
    yield* check(!isRunning(waiting), "expected retireSession to end the waiting process");
  });
  yield* calls.pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));

  const allowed = new Set([
    ...OWN_VARIABLES,
    ...Object.keys(withoutSubscriptionOverrides(installation.environment)),
    "SCENARIO_HOST_VARIABLE",
  ]);
  const all = yield* launches;
  for (const flag of ["--version", "auth", "--session-id", "--no-session-persistence"])
    yield* check(
      all.some(({ args }) => args.includes(flag)),
      `expected a launch with ${flag}`,
    );
  for (const { args, names } of all) {
    // A model call gets the relay's address, which the provider sets itself.
    const relayed = args.includes("--session-id") ? "ANTHROPIC_BASE_URL" : undefined;
    const leaked = names.filter((name) => !allowed.has(name) && name !== relayed);
    yield* check(leaked.length === 0, `\`claude ${args[0]}\` got ${leaked.join(", ")}`);
  }
});

NodeRuntime.runMain(
  main.pipe(Effect.provide(Layer.merge(nodeChildProcessSpawnerLayer, nodeFileSystemLayer))),
);
