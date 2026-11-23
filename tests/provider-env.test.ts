import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  AUTH_RESOLVED,
  providerEnv,
  rememberProviderSettings,
  requestEnvironment,
  resolveProviderSettings,
} from "../src/provider-env";

describe("provider settings", () => {
  afterEach(() => rememberProviderSettings({}));

  it("keeps what pi resolves and lays it over the process environment", async () => {
    const env = await resolveProviderSettings({
      env: async (name) => (name === "PI_CLAUDE_CLI_COMMAND" ? "/opt/claude" : undefined),
    });
    rememberProviderSettings(env);
    expect(env).toEqual({ PI_CLAUDE_CLI_COMMAND: "/opt/claude" });
    expect(providerEnv().PI_CLAUDE_CLI_COMMAND).toBe("/opt/claude");
    expect(providerEnv().PATH).toBe(process.env.PATH);
  });

  it("uses checked settings for partial requests, but not to fill an auth-resolved absence", () => {
    rememberProviderSettings({ PI_CLAUDE_CLI_ACCOUNTS_FILE: "/other/rules" });
    expect(requestEnvironment({}).PI_CLAUDE_CLI_ACCOUNTS_FILE).toBe("/other/rules");
    expect(
      requestEnvironment({ [AUTH_RESOLVED]: "1" }).PI_CLAUDE_CLI_ACCOUNTS_FILE,
    ).toBeUndefined();
  });

  it("asks pi only for the provider's settings", async () => {
    const asked: string[] = [];
    await resolveProviderSettings({ env: async (name) => (asked.push(name), undefined) });
    expect(asked).toEqual([
      "PI_CLAUDE_CLI_COMMAND",
      "PI_CLAUDE_CLI_CONFIG_DIR",
      "PI_CLAUDE_CLI_ACCOUNTS_FILE",
      "PI_CLAUDE_CLI_ALLOW_USAGE_CREDITS",
      "PI_CLAUDE_CLI_TRACE",
    ]);
  });
});
