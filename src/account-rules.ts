/** Optional project-directory rules for selecting a Claude Code config directory. */
import { execFileSync } from "node:child_process";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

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
  return {
    fallback: selector(data.default),
    directories: Object.entries(data.directories).map(
      ([name, value]) => [pathValue(name), selector(value)] as const,
    ),
  };
}

/** Resolve existing directories, retaining a branch-only suffix. A broken link is an error. */
function physicalDirectory(path: string): string {
  const dir = statSync(path, { throwIfNoEntry: false });
  if (dir) {
    if (!dir.isDirectory()) throw new Error(`not a directory: ${path}`);
    return realpathSync(path);
  }
  if (lstatSync(path, { throwIfNoEntry: false })) throw new Error(`broken directory link: ${path}`);
  const parent = dirname(path);
  if (parent === path) throw new Error(`missing filesystem root: ${path}`);
  return join(physicalDirectory(parent), basename(path));
}

/** Directory aliases can move without an edit to the rules file. */
function selectProject(rules: Rules, project: string): string | undefined {
  const seen = new Set<string>();
  let length = -1;
  let directory = rules.fallback;
  for (const [path, value] of rules.directories) {
    const key = physicalDirectory(path);
    if (seen.has(key)) throw new Error(`duplicate rule for ${key}`);
    seen.add(key);
    if (
      key.length > length &&
      (project === key || project.startsWith(key.endsWith(sep) ? key : key + sep))
    ) {
      length = key.length;
      directory = value;
    }
  }
  return directory === undefined ? undefined : physicalDirectory(directory);
}

// Git lists the main checkout first. Do not infer it from the name of a branch or worktree.
function projectPath(cwd: string): string {
  const dir = realpathSync(cwd);
  for (let root = dir; ; root = dirname(root)) {
    const marker = statSync(join(root, ".git"), { throwIfNoEntry: false });
    if (marker) {
      if (!marker.isFile()) return dir;
      const first = execFileSync("git", ["-C", root, "worktree", "list", "--porcelain", "-z"], {
        // A host (for example a Git hook) may be operating on a different repository.
        env: Object.fromEntries(
          Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
        ),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).split("\0", 1)[0];
      if (!first?.startsWith("worktree "))
        throw new Error("Git did not identify the main checkout");
      return physicalDirectory(join(first.slice(9), relative(root, dir)));
    }
    if (dirname(root) === root) return dir;
  }
}

let cached: { file: string; stamp: string; rules: Rules } | undefined;

/** Resolve against the Pi process directory. Null selects an absent child CLAUDE_CONFIG_DIR. */
export function accountDirectory(file: string, cwd = process.cwd()): string | undefined {
  try {
    const fd = openSync(pathValue(file), constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const s = fstatSync(fd, { bigint: true });
      if (!s.isFile()) throw new Error("expected a regular file");
      const stamp = `${s.dev}:${s.ino}:${s.size}:${s.ctimeNs}:${s.mtimeNs}`;
      if (cached?.file !== file || cached.stamp !== stamp) {
        cached = { file, stamp, rules: parseRules(readFileSync(fd, "utf8")) };
      }
      return selectProject(cached.rules, projectPath(cwd));
    } finally {
      closeSync(fd);
    }
  } catch (cause) {
    throw new Error(
      `Cannot select Claude login using PI_CLAUDE_CLI_ACCOUNTS_FILE (${file}): ${cause instanceof Error ? cause.message : "unreadable rules"}. Fix the rules before retrying.`,
    );
  }
}
