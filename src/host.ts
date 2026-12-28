/**
 * The provider for hosts other than pi's extension loader, such as a Pi Roam plugin: compiled to one
 * file without dependencies (`vp pack`), because such a host may bundle plugins itself and takes
 * neither `import()` nor `import.meta`.
 *
 * A host names the Claude Code installation of every request itself. No `PI_CLAUDE_CLI_*` setting is
 * read, and no variable of this process reaches the CLI. Usage credits are never allowed.
 */

import type {
  Api,
  AssistantMessageEventStream,
  Context,
  Model,
  SimpleStreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import {
  type CatalogueModel,
  type ProviderModel,
  providerModelsForAccount,
} from "./account-models.ts";
import { isSupportedCliVersion } from "./cli-requirements.ts";
import { probeAccountModels, probeCliVersion } from "./model-probe.ts";
import { startProviderRuntime } from "./provider-runtime.ts";
import type { ClaudeInstallation } from "./subscription-env.ts";

export type { CatalogueModel, ClaudeInstallation, ProviderModel };
export { MIN_SUPPORTED_CLI_VERSION } from "./cli-requirements.ts";

/** A model call's options: pi's own, and the installation it runs on. */
export type HostRequestOptions = Omit<SimpleStreamOptions, "env"> & {
  /** The CLI's working directory. */
  readonly cwd: string;
  readonly installation: ClaudeInstallation;
};

/** The Claude processes of one host. */
export interface HostRuntime {
  /**
   * Serve one model call on `stream`, which gets the events and exactly one terminal event.
   * `model.compat.supportsMidConvoSystemMessages` says where pi's later system messages go; without
   * it, the catalogue of the pi-ai this file was built with does.
   */
  readonly request: (
    stream: AssistantMessageEventStream,
    model: Model<Api>,
    context: Context | TranscriptContext,
    options: HostRequestOptions,
  ) => void;
  /**
   * End the Claude process parked for the session a request named, also one that waits for a tool
   * result, and wait until it is gone. Does nothing when none is parked; a request still running
   * ends by its own signal.
   */
  readonly retireSession: (sessionId: string) => Promise<void>;
  /** End every Claude process. The runtime cannot be used again. */
  readonly dispose: () => Promise<void>;
}

/** Start a runtime; the first request builds it. */
export function startHostRuntime(): HostRuntime {
  const runtime = startProviderRuntime(undefined, { PI_CLAUDE_CLI_TRACE: "off" });
  return {
    request: runtime.startEpisode,
    retireSession: runtime.retireSession,
    dispose: runtime.dispose,
  };
}

/** What `claude --version` says: none when it is missing or prints no version. */
export type InstalledVersion =
  | { readonly kind: "none" }
  | { readonly kind: "tooOld" | "supported"; readonly version: string };

/** Ask the installed CLI for its version. */
export async function installedVersion(
  installation: ClaudeInstallation,
  signal: AbortSignal | undefined,
): Promise<InstalledVersion> {
  const version = await probeCliVersion(signal, snapshotOf(installation), installation.environment);
  if (version === undefined) return { kind: "none" };
  return { kind: isSupportedCliVersion(version) ? "supported" : "tooOld", version };
}

/**
 * The models the account offers, joined with `catalogue` (pi's Anthropic models). Spends no tokens.
 *
 * @returns None when the CLI did not answer or named no model.
 */
export async function accountModels(
  installation: ClaudeInstallation,
  catalogue: ReadonlyArray<CatalogueModel>,
  signal: AbortSignal | undefined,
): Promise<ReadonlyArray<ProviderModel>> {
  const account = await probeAccountModels(
    signal,
    snapshotOf(installation),
    installation.environment,
  );
  return providerModelsForAccount(catalogue, account) ?? [];
}

const snapshotOf = ({ command, configDir }: ClaudeInstallation) => ({
  XDG_STATE_HOME: undefined,
  PI_CLAUDE_CLI_COMMAND: command,
  CLAUDE_CONFIG_DIR: configDir,
});
