import { describe, expect, it } from "vite-plus/test";
import { defaultCliAuthStatusFile } from "../src/cli-auth";
import {
  childEnvironment,
  claudeCommand,
  claudeConfigEnvironment,
  claudeInstallationKey,
  environmentHash,
} from "../src/subscription-env";

describe("the Claude Code installation", () => {
  it("is claude on PATH with its own config by default", () => {
    expect(claudeCommand({})).toBe("claude");
    expect(claudeConfigEnvironment({})).toEqual({});
    expect(claudeInstallationKey({})).toBeUndefined();
    expect(claudeCommand({ PI_CLAUDE_CLI_COMMAND: "  " })).toBe("claude");
  });

  it("follows PI_CLAUDE_CLI_COMMAND and PI_CLAUDE_CLI_CONFIG_DIR", () => {
    const env = { PI_CLAUDE_CLI_COMMAND: "/opt/claude", PI_CLAUDE_CLI_CONFIG_DIR: "/cfg" };
    expect(claudeCommand(env)).toBe("/opt/claude");
    expect(claudeConfigEnvironment(env)).toEqual({ CLAUDE_CONFIG_DIR: "/cfg" });
    expect(claudeInstallationKey(env)).toBeDefined();
  });

  it("keeps another installation's login status in its own file", () => {
    const state = { XDG_STATE_HOME: "/state" };
    expect(defaultCliAuthStatusFile(state)).toBe("/state/pi-claude-cli/v2/auth-status.json");
    const other = defaultCliAuthStatusFile({ ...state, PI_CLAUDE_CLI_CONFIG_DIR: "/cfg" });
    expect(other).toMatch(/^\/state\/pi-claude-cli\/v2\/auth-status-[0-9a-f]{12}\.json$/);
    expect(defaultCliAuthStatusFile({ ...state, PI_CLAUDE_CLI_COMMAND: "/opt/claude" })).not.toBe(
      other,
    );
  });
});

describe("a host's environment", () => {
  it("replaces this process's, under what the launch sets and removes", () => {
    const own = { CLAUDE_CONFIG_DIR: undefined, DISABLE_COMPACT: "1" };
    expect(childEnvironment(undefined, own)).toEqual({ extendEnv: true, env: own });
    const child = childEnvironment(
      { PATH: "/bin", ANTHROPIC_API_KEY: "sk", CLAUDE_CONFIG_DIR: "/other", DISABLE_COMPACT: "0" },
      own,
    );
    expect(child).toEqual({ extendEnv: false, env: { PATH: "/bin", ...own } });
  });

  it("is told apart by its variables, not by their order", () => {
    const hash = environmentHash({ PATH: "/bin", HOME: "/home/a" });
    expect(environmentHash({ HOME: "/home/a", LANG: undefined, PATH: "/bin" })).toBe(hash);
    expect(environmentHash({ HOME: "/home/b", PATH: "/bin" })).not.toBe(hash);
    expect(environmentHash({})).toBeDefined();
    expect(environmentHash(undefined)).toBeUndefined();
  });
});
