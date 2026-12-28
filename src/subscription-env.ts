/**
 * The environment variables that would move the Claude CLI off the
 * subscription login. Pure and free of Effect imports: the auth check that
 * `index.ts` runs at pi start uses it as well as every launch.
 */

import { createHash } from "node:crypto";
import { accountDirectory } from "./account-rules.ts";
import { providerEnv } from "./provider-env.ts";

/**
 * Environment variables that redirect the CLI away from its subscription
 * login: an API key or token, a gateway, or another model provider (Bedrock,
 * Vertex, Foundry, Claude Platform on AWS). Never forwarded: turns would bill
 * another account, or fail against a gateway that was meant for another
 * tool. The names are Claude Code's (code.claude.com/docs/en/env-vars).
 */
export const SUBSCRIPTION_OVERRIDE_ENV_VARS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_FOUNDRY_API_KEY",
  "ANTHROPIC_FOUNDRY_AUTH_TOKEN",
  "ANTHROPIC_AWS_API_KEY",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_MANTLE",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_ANTHROPIC_AWS",
] as const;

/** `env` without the variables that would move the CLI off the subscription. */
export function withoutSubscriptionOverrides(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const kept = { ...env };
  for (const name of SUBSCRIPTION_OVERRIDE_ENV_VARS) delete kept[name];
  return kept;
}

/**
 * The Claude Code executable: `PI_CLAUDE_CLI_COMMAND` (a path or a name on
 * `PATH`), or `claude`. Every launch, probe and auth check uses it.
 */
export function claudeCommand(
  env: Readonly<Record<string, string | undefined>> = providerEnv(),
): string {
  const command = env.PI_CLAUDE_CLI_COMMAND?.trim();
  return command !== undefined && command.length > 0 ? command : "claude";
}

/**
 * The CLI's configuration directory for every launch, probe and auth check:
 * `PI_CLAUDE_CLI_CONFIG_DIR` as `CLAUDE_CONFIG_DIR`, or nothing, which leaves
 * an inherited `CLAUDE_CONFIG_DIR` (or the CLI's default) in place.
 */
export function claudeConfigEnvironment(
  env: Readonly<Record<string, string | undefined>> = providerEnv(),
): { CLAUDE_CONFIG_DIR?: string | undefined } {
  if (env.PI_CLAUDE_CLI_ACCOUNTS_FILE !== undefined)
    return { CLAUDE_CONFIG_DIR: accountDirectory(env.PI_CLAUDE_CLI_ACCOUNTS_FILE) };
  const directory = env.PI_CLAUDE_CLI_CONFIG_DIR?.trim();
  return directory !== undefined && directory.length > 0 ? { CLAUDE_CONFIG_DIR: directory } : {};
}

/** The Claude Code one request or probe runs, as a host that keeps its own settings names it (`host.ts`). */
export interface ClaudeInstallation {
  /** The executable: a path, or a name on the `PATH` of `environment`. */
  readonly command: string;
  /** `CLAUDE_CONFIG_DIR`; undefined is the CLI's default, whatever this process inherited. */
  readonly configDir: string | undefined;
  /**
   * All the CLI inherits, in place of this process's environment, less the variables that would move
   * it off the subscription.
   */
  readonly environment: Readonly<Record<string, string | undefined>>;
}

/**
 * How a CLI process gets `own`, the variables a launch sets: over the host's `environment` when it
 * gave one, else over this process's.
 */
export function childEnvironment(
  environment: ClaudeInstallation["environment"] | undefined,
  own: Readonly<Record<string, string | undefined>>,
): { readonly extendEnv: boolean; readonly env: Record<string, string | undefined> } {
  return environment === undefined
    ? { extendEnv: true, env: { ...own } }
    : { extendEnv: false, env: { ...withoutSubscriptionOverrides(environment), ...own } };
}

/**
 * What a launch signature keeps of a host's environment, which may hold secrets: equal for equal
 * variables, in any order. Undefined when the host gave none.
 */
export function environmentHash(
  environment: ClaudeInstallation["environment"] | undefined,
): string | undefined {
  if (environment === undefined) return undefined;
  const variables = Object.keys(environment)
    .filter((name) => environment[name] !== undefined)
    .sort()
    .map((name) => [name, environment[name]]);
  return createHash("sha256").update(JSON.stringify(variables)).digest("hex");
}

/** Pin the selection, without retaining credentials or a rules filename that could be reread. */
export function installationSnapshot(env = providerEnv()) {
  return {
    XDG_STATE_HOME: env.XDG_STATE_HOME,
    PI_CLAUDE_CLI_COMMAND: claudeCommand(env),
    CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR,
    ...claudeConfigEnvironment(env),
  };
}

/**
 * A short name for the installation the provider talks to, or none for the
 * default one: different installations keep their login state apart.
 */
export function claudeInstallationKey(
  env: Readonly<Record<string, string | undefined>> = providerEnv(),
): string | undefined {
  const command = claudeCommand(env);
  const { CLAUDE_CONFIG_DIR: directory } = { ...env, ...claudeConfigEnvironment(env) };
  if (command === "claude" && directory === undefined) return undefined;
  return `${command}\u0000${directory ?? ""}`;
}
