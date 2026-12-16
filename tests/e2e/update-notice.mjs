import assert from "node:assert/strict";
import { once } from "node:events";
import extension from "../../index.ts";
import { defaultCliUpdateFile, fileCliUpdateStore } from "../../src/cli-update.ts";
import { installationSnapshot } from "../../src/subscription-env.ts";

// The scenario puts the 9.9.9 stub first on PATH. Seed a fresh cache so npm is never asked.
const declined = process.env.CLAUDE_STUB_DECLINED_VERSION;
assert.ok(process.env.SCENARIO_TMP);
const env = {
  PI_CLAUDE_CLI_COMMAND: "claude",
  PI_CLAUDE_CLI_CONFIG_DIR: process.env.SCENARIO_TMP,
  PI_CLAUDE_CLI_ACCOUNTS_FILE: undefined,
  XDG_STATE_HOME: process.env.SCENARIO_TMP,
};
const store = fileCliUpdateStore(defaultCliUpdateFile(installationSnapshot(env)));
const cached = JSON.stringify({ checkedAt: Date.now(), published: { latest: "10.0.0" }, declined });
await store.write(cached);

const starts = [];
const calls = [];
extension({
  on(event, handler) {
    if (event === "session_start") starts.push(handler);
  },
  registerProvider() {},
  registerCommand() {},
});
const ctx = {
  hasUI: true,
  modelRegistry: { getProviderAuth: async () => ({ env }) },
  ui: {
    async confirm(...args) {
      calls.push(["confirm", ...args]);
      return false;
    },
    notify: (...args) => calls.push(["notify", ...args]),
  },
};
for (const start of starts) await start({ reason: "startup" }, ctx);
// The startup handler deliberately doesn't await the check. Let its I/O finish, even if silent.
await once(process, "beforeExit");
const notice =
  "Claude Code 9.9.9 is installed; 10.0.0 is out. Run /pi-claude-cli-update to update.";
assert.deepEqual(calls, declined ? [] : [["notify", notice, "info"]]);
assert.equal(await store.read(), cached);
