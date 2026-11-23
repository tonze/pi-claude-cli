import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { accountDirectory } from "../src/account-rules.ts";

const fixtures: string[] = [];
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "account-rules-")));
  fixtures.push(root);
  const file = join(root, "rules.json");
  const save = (data: unknown) => {
    writeFileSync(`${file}.new`, JSON.stringify(data));
    renameSync(`${file}.new`, file);
  };
  return { root, file, save };
}
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of fixtures.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("account rules", () => {
  it("uses the longest whole-directory match and checks atomic replacements", () => {
    const { root, file, save } = fixture();
    const repo = join(root, "repo");
    const sub = join(repo, "sub");
    const similar = repo + "-work";
    mkdirSync(sub, { recursive: true });
    mkdirSync(similar);
    save({ default: null, directories: { [root]: "/parent", [repo]: "/project", [sub]: null } });
    expect(accountDirectory(file, repo)).toBe("/project");
    expect(accountDirectory(file, sub)).toBeUndefined();
    expect(accountDirectory(file, similar)).toBe("/parent");
    save({ default: "/changed", directories: {} });
    expect(accountDirectory(file, similar)).toBe("/changed");
    writeFileSync(file, "{");
    expect(() => accountDirectory(file, similar)).toThrow(/invalid JSON/);
    renameSync(file, file + ".away");
    expect(() => accountDirectory(file, similar)).toThrow(/PI_CLAUDE_CLI_ACCOUNTS_FILE/);
  });

  it("matches a physical cwd to a rule written through a symlink", () => {
    const { root, file, save } = fixture();
    const physical = join(root, "physical"),
      alias = join(root, "alias");
    mkdirSync(physical);
    symlinkSync(physical, alias);
    save({ default: null, directories: { [alias]: "/selected" } });
    expect(accountDirectory(file, physical)).toBe("/selected");
    const other = join(root, "other");
    mkdirSync(other);
    symlinkSync(other, `${alias}.new`);
    renameSync(`${alias}.new`, alias);
    expect(accountDirectory(file, physical)).toBeUndefined();
    expect(accountDirectory(file, other)).toBe("/selected");
    save({ default: null, directories: { [alias]: null, [other]: "/other" } });
    expect(() => accountDirectory(file, physical)).toThrow(/duplicate rule/);
  });

  it("maps a linked checkout and its subdirectory to their main checkout", () => {
    const { root, file, save } = fixture();
    const main = join(root, "main");
    const linked = join(root, "feature");
    execFileSync("git", ["init", "-q", main]);
    execFileSync("git", [
      "-C",
      main,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "fixture",
    ]);
    execFileSync("git", ["-C", main, "worktree", "add", "-q", "--detach", linked]);
    mkdirSync(join(linked, "src", "only-on-branch"), { recursive: true });
    const shared = join(root, "shared");
    mkdirSync(shared);
    symlinkSync(shared, join(main, "src"));
    const other = join(root, "other");
    execFileSync("git", ["init", "-q", other]);
    vi.stubEnv("GIT_DIR", join(other, ".git"));
    vi.stubEnv("GIT_COMMON_DIR", join(other, ".git"));
    save({ default: null, directories: { [main]: "/project", [join(main, "src")]: "/nested" } });
    expect(accountDirectory(file, linked)).toBe("/project");
    expect(accountDirectory(file, join(linked, "src"))).toBe("/nested");
    expect(accountDirectory(file, join(linked, "src", "only-on-branch"))).toBe("/nested");
  });

  it.each([
    {},
    { default: false, directories: {} },
    { default: null, directories: [] },
    { default: null, directories: { relative: null } },
    { default: null, directories: { "/unused": "~/bad" } },
  ])("rejects invalid rules before choosing a login", (data) => {
    const { root, file, save } = fixture();
    save(data);
    expect(() => accountDirectory(file, root)).toThrow(/Cannot select Claude login/);
  });
});
