/**
 * Pi extension entry point for pi-claude-cli.
 *
 * Registers the `pi-claude-cli` provider, which serves pi model calls through
 * the Claude Code CLI so they run on the user's Claude subscription. pi owns
 * the prompt, tools and conversation.
 *
 * This file stays free of Effect imports. The provider's runtime is loaded on
 * the first model call: importing Effect at the top would cost every pi
 * start about 135 ms and 60 MB, used or not.
 */

import { createHash } from "node:crypto";
import * as piAi from "@earendil-works/pi-ai";
import {
  type Api,
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
  type Model,
  type Provider,
} from "@earendil-works/pi-ai";
import { registerApiProvider } from "@earendil-works/pi-ai/compat";
import { getBuiltinModels as getModels } from "@earendil-works/pi-ai/providers/all";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { builtinProviderModels, type ProviderModel } from "./src/account-models.ts";
import {
  type CliAuthStatusCache,
  createCliAuthStatusCache,
  defaultCliAuthStatusFile,
  describeCliAuthStatus,
  fileCliAuthStatusStore,
  probeCliAuthStatus,
  providerAuthCheck,
} from "./src/cli-auth.ts";
import {
  createCliUpdateChecker,
  defaultCliUpdateFile,
  defaultCliUpdateProbes,
  describeCliUpdate,
  fileCliUpdateStore,
  probeInstalledCliVersion,
  runCliUpdate,
} from "./src/cli-update.ts";
import { createEventBridge } from "./src/event-bridge.ts";
import { claudeInstallationKey, installationSnapshot } from "./src/subscription-env.ts";
import {
  AUTH_RESOLVED,
  rememberProviderSettings,
  requestEnvironment,
  resolveProviderSettings,
} from "./src/provider-env.ts";
import {
  createModelRefresh,
  describeModelRefresh,
  type ModelRefreshResult,
  NETWORK_REFRESH_DELAY_MS,
  waitUnlessAborted,
} from "./src/model-refresh.ts";
import { rewriteOverflowMessage } from "./src/overflow.ts";
import type { ProviderRuntime } from "./src/provider-runtime.ts";
import { endStreamWithError } from "./src/terminal-event.ts";

const PROVIDER_ID = "pi-claude-cli";

/** What pi's `/login` says for this provider: the CLI owns the login. */
const LOGIN_HINT =
  "Claude Code manages its own login. Run `claude auth login` in a terminal; pi-claude-cli uses it automatically. `/pi-claude-cli-status` shows what it finds.";

/** One of the provider's models as pi's model list holds it. */
const piModel = (model: ProviderModel): Model<Api> => ({
  ...model,
  api: PROVIDER_ID,
  provider: PROVIDER_ID,
  baseUrl: PROVIDER_ID,
});

type StartEpisode = ProviderRuntime["startEpisode"];

const authCaches = new Map<string, CliAuthStatusCache>();
/**
 * One login cache per installation: pi runs this factory
 * once per session (sub-agents included), and each would otherwise read the
 * file and launch `claude auth status` again.
 */
function cliAuthStatus(snapshot: ReturnType<typeof installationSnapshot>): CliAuthStatusCache {
  const path = defaultCliAuthStatusFile(snapshot);
  let cache = authCaches.get(path);
  if (!cache) {
    cache = createCliAuthStatusCache(
      () => probeCliAuthStatus(undefined, snapshot),
      fileCliAuthStatusStore(path),
    );
    authCaches.set(path, cache);
  }
  return cache;
}

/** One selection for the check, user confirmation and eventual update. */
const commandSnapshot = async (ctx: ExtensionContext) => {
  const auth = await ctx.modelRegistry.getProviderAuth(PROVIDER_ID);
  return installationSnapshot({ ...process.env, ...auth?.env });
};
const cliUpdate = (snapshot: ReturnType<typeof installationSnapshot>) =>
  createCliUpdateChecker(
    defaultCliUpdateProbes(snapshot),
    fileCliUpdateStore(defaultCliUpdateFile(snapshot)),
  );
/** pi runs the factory once per session; the startup offer is made once per process. */
let cliUpdateOffered = false;

/** End a stream whose provider runtime could not even be loaded. */
function failStream(
  piStream: AssistantMessageEventStream,
  model: Model<Api>,
  cause: unknown,
): void {
  const reason = cause instanceof Error ? cause.message : String(cause);
  endStreamWithError(
    piStream,
    createEventBridge(piStream, model).getOutput(),
    "error",
    `pi-claude-cli could not start its provider runtime: ${reason}`,
  );
}

export default function (pi: ExtensionAPI) {
  try {
    const catalogue = getModels("anthropic");
    let sessionSettings: Record<string, string> | undefined;
    const rememberSettings = (settings: Record<string, string>) => {
      sessionSettings = settings;
      rememberProviderSettings(settings);
    };
    // Until pi has refreshed (and on a pi without dynamic models) the list
    // is pi's whole Anthropic catalogue.
    const builtin = builtinProviderModels(catalogue).map(piModel);
    let published:
      | { key: string | undefined; models: typeof builtin; result: ModelRefreshResult }
      | undefined;
    const currentPublication = () => {
      if (!published) return undefined;
      const current = installationSnapshot({ ...process.env, ...sessionSettings });
      return published.key === claudeInstallationKey(current) ? published : undefined;
    };
    // The probe is loaded on demand: it brings Effect with it.
    const probe = () => import("./src/model-probe.ts");

    // One runtime per extension instance: pi calls this factory once per
    // session and emits `session_shutdown` before tearing it down.
    let loaded: Promise<ProviderRuntime> | undefined;
    const provider = (
      env: Record<string, string | undefined> | undefined,
    ): Promise<ProviderRuntime> =>
      (loaded ??= import("./src/provider-runtime.ts").then((module) =>
        module.startProviderRuntime(undefined, requestEnvironment(env)),
      ));
    /** The runtime if one was ever loaded; nothing is loaded just to ask. */
    const loadedRuntime = async () => await loaded?.catch(() => undefined);

    // pi needs the stream back synchronously, so the episode starts once the
    // runtime has loaded and the stream is returned at once.
    const streamSimple = (
      model: Parameters<StartEpisode>[1],
      context: Parameters<StartEpisode>[2],
      options?: Parameters<StartEpisode>[3],
    ): AssistantMessageEventStream => {
      const piStream = createAssistantMessageEventStream();
      provider(options?.env).then(
        (runtime) => runtime.startEpisode(piStream, model, context, options),
        (cause) => failStream(piStream, model, cause),
      );
      return piStream;
    };

    // A parked process is a cache of the history it acknowledged. Every event
    // that replaces or rewrites that history retires it; the next call
    // imports pi's current history into a fresh process. Nothing is loaded
    // just to retire nothing.
    const retireParked = async () => {
      await (await loadedRuntime())?.retireParkedProcesses();
    };
    pi.on("session_start", retireParked);
    pi.on("model_select", retireParked);
    pi.on("session_tree", retireParked);
    pi.on("session_compact", retireParked);

    // pi disposes a session's resources by its id, also for sessions that
    // are not this extension's own, such as a sub-agent's that called this
    // provider through pi-ai: its parked process goes with it rather than
    // waiting out the keepalive. A pi-ai older than the hook has no such
    // export, which a namespace import reads as undefined.
    const registerCleanup: typeof piAi.registerSessionResourceCleanup | undefined =
      piAi.registerSessionResourceCleanup;
    const unregisterCleanup =
      typeof registerCleanup === "function"
        ? registerCleanup((sessionId) => {
            void loadedRuntime().then((runtime) => runtime?.retireSession(sessionId));
          })
        : undefined;

    // Disposing ends every CLI process and timer, which is what lets print
    // mode exit. A disposed runtime cannot be reused, so the next call
    // builds a fresh one.
    pi.on("session_shutdown", async () => {
      unregisterCleanup?.();
      const current = loaded;
      loaded = undefined;
      await (await current?.catch(() => undefined))?.dispose();
    });

    // pi.registerProvider() feeds pi's provider composer, but pi's default
    // stream fn resolves model.api against pi-ai's global api registry
    // instead; print mode and nested agent loops take that path. Register
    // the custom api id there too.
    registerApiProvider({ api: PROVIDER_ID, stream: streamSimple, streamSimple }, PROVIDER_ID);

    // Overflow recovery: rewrite provider-scoped context-limit errors to
    // the prefix pi's auto-compaction recognizes (see src/overflow.ts).
    pi.on("message_end", (event, ctx) =>
      rewriteOverflowMessage(event.message, ctx.model?.provider),
    );

    /**
     * Tell the user when a newer Claude Code is out and offer `claude update`.
     * At startup it stays quiet unless an update is out that the user has not
     * declined; from the command it always answers and asks npm afresh.
     */
    const offerCliUpdate = async (
      ctx: ExtensionContext,
      { requested }: { readonly requested: boolean },
    ): Promise<void> => {
      const snapshot = await commandSnapshot(ctx);
      const checker = cliUpdate(snapshot);
      const check = await checker.check({ force: requested });
      if (!requested) {
        if (check?.updateAvailable && !check.declined) {
          ctx.ui.notify(
            `Claude Code ${check.installed} is installed; ${check.available} is out. Run /pi-claude-cli-update to update.`,
            "info",
          );
        }
        return;
      }
      const { level, message } = describeCliUpdate(check);
      if (check === undefined || !check.updateAvailable) {
        ctx.ui.notify(message, level);
        return;
      }
      const accepted = await ctx.ui.confirm(
        "Update Claude Code?",
        `${message}\n\nRun \`claude update\` now?`,
      );
      if (!accepted) {
        await checker.decline(check.available);
        ctx.ui.notify(
          `Claude Code ${check.available} skipped. Run /pi-claude-cli-update or \`claude update\` to update later.`,
          "info",
        );
        return;
      }
      ctx.ui.notify(`Updating Claude Code to ${check.available}…`, "info");
      const result = await runCliUpdate(undefined, snapshot);
      const installed = await probeInstalledCliVersion(undefined, snapshot);
      if (!result.ok || installed === check.installed) {
        ctx.ui.notify(
          `\`claude update\` did not update Claude Code ${check.installed}. Run it in a terminal to see why.${
            result.output.length > 0 ? `\n${result.output}` : ""
          }`,
          "error",
        );
        return;
      }
      // Parked processes run the old binary; the model list is the old CLI's.
      await retireParked();
      await ctx.modelRegistry.refresh({
        providers: [PROVIDER_ID],
        force: true,
        allowNetwork: true,
      });
      ctx.ui.notify(
        `Claude Code updated to ${installed ?? check.available}; the pi-claude-cli model list is refreshed.`,
        "info",
      );
    };

    pi.on("session_start", (event, ctx) => {
      if (cliUpdateOffered || event.reason !== "startup" || !ctx.hasUI) return;
      cliUpdateOffered = true;
      // In the background: pi start does not wait for the CLI or npm. A
      // session replaced meanwhile leaves a stale ctx; its calls may throw.
      void offerCliUpdate(ctx, { requested: false }).catch(() => undefined);
    });

    pi.registerCommand("pi-claude-cli-status", {
      description: "Check that Claude Code is installed, logged in and up to date",
      handler: async (_args, ctx) => {
        const snapshot = await commandSnapshot(ctx);
        const { level, message } = describeCliAuthStatus(await cliAuthStatus(snapshot).refresh());
        ctx.ui.notify(message, level);
        const update = describeCliUpdate(await cliUpdate(snapshot).check({ force: true }));
        ctx.ui.notify(update.message, update.level);
      },
    });

    pi.registerCommand("pi-claude-cli-update", {
      description: "Update Claude Code (`claude update`) when a newer version is out",
      handler: async (_args, ctx) => {
        await offerCliUpdate(ctx, { requested: true });
      },
    });

    pi.registerCommand("pi-claude-cli-models", {
      description: "Ask Claude Code again which models your account offers",
      handler: async (_args, ctx) => {
        const previous = published;
        const { errors } = await ctx.modelRegistry.refresh({
          providers: [PROVIDER_ID],
          force: true,
          allowNetwork: true,
        });
        const error = errors.get(PROVIDER_ID);
        const current = currentPublication();
        const { level, message } = describeModelRefresh(
          current === previous ? undefined : current?.result,
          error,
        );
        ctx.ui.notify(message, level);
      },
    });

    const nativeProvider: Provider = {
      id: PROVIDER_ID,
      name: PROVIDER_ID,
      baseUrl: PROVIDER_ID,
      auth: {
        // The CLI owns the credentials; nothing here reads or stores them.
        // pi offers the models while the CLI is installed and not logged
        // out, and a subscription login reports as OAuth so pi labels the
        // list-price cost "(sub)".
        apiKey: {
          name: "Claude Code login",
          // Both read the provider's settings through pi first, so the
          // launches, the probes and this check see the same installation.
          check: async ({ ctx, signal, credential }) => {
            const settings = await resolveProviderSettings(ctx, credential?.env);
            rememberSettings(settings);
            return providerAuthCheck(
              await cliAuthStatus(installationSnapshot({ ...process.env, ...settings })).status(
                signal,
              ),
            );
          },
          resolve: async ({ ctx, credential }) => {
            const env = await resolveProviderSettings(ctx, credential?.env);
            return {
              auth: { apiKey: "unused" },
              env: { ...env, [AUTH_RESOLVED]: "1" },
              source: "Claude Code CLI",
            };
          },
        },
        // Present only so pi knows the OAuth-shaped check above is a
        // subscription. It never logs in: `claude auth login` does.
        oauth: {
          name: "Claude subscription (managed by Claude Code)",
          isSubscription: true,
          login: async () => {
            throw new Error(LOGIN_HINT);
          },
          refresh: async (credential) => credential,
          toAuth: async () => ({ apiKey: "unused" }),
        },
      },
      getModels: () => currentPublication()?.models ?? builtin,
      // pi 1.x refreshes dynamic lists.
      refreshModels: async (context) => {
        // Pi restores offline models before resolving this provider’s auth context.
        if (!context.allowNetwork && sessionSettings === undefined) {
          await context.publish({
            update: () => {
              published = undefined;
            },
          });
          return;
        }
        const credentialEnv =
          context.allowNetwork && context.credential?.type === "api_key"
            ? context.credential.env
            : undefined;
        // An online refresh uses ordinary credential settings, never a model call’s overrides.
        if (credentialEnv) rememberSettings(credentialEnv);
        const snapshot = installationSnapshot({ ...process.env, ...sessionSettings });
        const key = claudeInstallationKey(snapshot);
        const installation = createHash("sha256")
          .update(key ?? "default")
          .digest("hex");
        // Pin both probes to this request's installation before the startup delay.
        const refreshModels = createModelRefresh(
          catalogue,
          {
            installation,
            version: async (signal) => (await probe()).probeCliVersion(signal, snapshot),
            models: async (signal) => (await probe()).probeAccountModels(signal, snapshot),
          },
          Date.now,
          (signal) => waitUnlessAborted(NETWORK_REFRESH_DELAY_MS, signal),
        );
        const result = await refreshModels(context);
        const refreshed = result.models.map(piModel);
        if (context.signal.aborted) return;
        await context.publish({
          update: () => {
            published = { key, models: refreshed, result };
          },
        });
      },
      // Only this provider's own api reaches here, whose options are pi's
      // stream options; pi's composer serves `stream` with `streamSimple`
      // for extension providers in the same way.
      stream: (model, context, options) =>
        streamSimple(model, context, options as Parameters<StartEpisode>[3] | undefined),
      streamSimple,
    };
    pi.registerProvider(nativeProvider);
  } catch (err) {
    console.error(`[pi-claude-cli] Failed to register provider:`, err);
  }
}
