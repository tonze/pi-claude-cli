/** Optional project-directory rules for selecting a Claude Code config directory. */
import { execFileSync } from "node:child_process";
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

interface Rules {
  readonly fallback: string | undefined;
  readonly directories: ReadonlyArray<readonly [string, string | undefined]>;
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function pathValue(value: unknown): string {
  if (
    typeof value !== "string" ||
    !isAbsolute(value) ||
    resolve(value) !== value ||
    value.includes("\0")
  )
    throw new Error("use normalized absolute paths for directory names");
  return value;
}

function selector(value: unknown): string | undefined {
  return value === null ? undefined : pathValue(value);
}

function parseRules(text: string): Rules {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("invalid JSON");
  }
  if (
    !record(data) ||
    !Object.hasOwn(data, "default") ||
    !record(data.directories) ||
    Object.keys(data).length !== 2
  )
    throw new Error(
      'expected {"default": <path or null>, "directories": {<path>: <path or null>}}',
    );
  const directories = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(data.directories)) {
    const path = pathValue(name);
    const dir = statSync(path, { throwIfNoEntry: false });
    if (dir && !dir.isDirectory()) throw new Error(`rule root is not a directory: ${path}`);
    const key = dir ? realpathSync(path) : path;
    if (directories.has(key)) throw new Error(`duplicate rule for ${key}`);
    directories.set(key, selector(value));
  }
  return {
    fallback: selector(data.default),
    directories: [...directories].sort(([a], [b]) => b.length - a.length),
  };
}

// Git lists the main checkout first. Do not infer it from the name of a branch or worktree.
function projectPath(cwd: string): string {
  const dir = realpathSync(cwd);
  for (let root = dir; ; root = dirname(root)) {
    const marker = statSync(join(root, ".git"), { throwIfNoEntry: false });
    if (marker) {
      if (!marker.isFile()) return dir;
      const first = execFileSync("git", ["-C", root, "worktree", "list", "--porcelain", "-z"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).split("\0", 1)[0];
      if (!first?.startsWith("worktree "))
        throw new Error("Git did not identify the main checkout");
      return join(realpathSync(first.slice(9)), relative(root, dir));
    }
    if (dirname(root) === root) return dir;
  }
}

let cached: { file: string; stamp: string; cwd: string; directory: string | undefined } | undefined;

/** Resolve against the Pi process directory. Null selects an absent child CLAUDE_CONFIG_DIR. */
export function accountDirectory(file: string, cwd = process.cwd()): string | undefined {
  try {
    const fd = openSync(pathValue(file), constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const s = fstatSync(fd, { bigint: true });
      if (!s.isFile()) throw new Error("expected a regular file");
      const stamp = `${s.dev}:${s.ino}:${s.size}:${s.ctimeNs}:${s.mtimeNs}`;
      if (cached?.file === file && cached.stamp === stamp && cached.cwd === cwd)
        return cached.directory;
      const rules = parseRules(readFileSync(fd, "utf8"));
      const project = projectPath(cwd);
      const match = rules.directories.find(
        ([path]) => project === path || project.startsWith(path.endsWith(sep) ? path : path + sep),
      );
      const directory = match ? match[1] : rules.fallback;
      cached = { file, stamp, cwd, directory };
      return directory;
    } finally {
      closeSync(fd);
    }
  } catch (cause) {
    throw new Error(
      `Cannot select Claude login using PI_CLAUDE_CLI_ACCOUNTS_FILE (${file}): ${cause instanceof Error ? cause.message : "unreadable rules"}. Fix the rules before retrying.`,
    );
  }
}
