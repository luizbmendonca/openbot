import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { frozenMigrationProblems, MIGRATIONS_DIR } from "./frozen-migrations";

function git(...args: string[]): string {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 << 20,
  });
}

function newestReleaseTag(): string | undefined {
  let tags: string;
  try {
    tags = git("ls-remote", "--tags", "--refs", "--sort=-v:refname", "origin", "v*");
  } catch {
    tags = git("tag", "--list", "--sort=-v:refname", "v*");
    const localTag = /^v\d+\.\d+\.\d+$/m.exec(tags)?.[0];
    if (!localTag) throw new Error("Could not read release tags from origin or this checkout.");
    return localTag;
  }
  const release = /(?:^|\/)(v\d+\.\d+\.\d+)$/m.exec(tags)?.[1];
  return release ?? /^v\d+\.\d+\.\d+$/m.exec(git("tag", "--list", "--sort=-v:refname", "v*"))?.[0];
}

function workflowBase(): string {
  const eventFile = process.env.GITHUB_EVENT_PATH;
  const eventName = process.env.GITHUB_EVENT_NAME;
  if (!eventFile || (eventName !== "pull_request" && eventName !== "push")) {
    throw new Error("No v* release tag. Pass --tag to select a migration baseline.");
  }

  const event: { pull_request?: { base?: { sha?: string } }; before?: string } = JSON.parse(
    readFileSync(eventFile, "utf8"),
  );
  const base = eventName === "pull_request" ? event.pull_request?.base?.sha : event.before;
  if (typeof base !== "string" || !/^[0-9a-f]{40}$/.test(base) || base === "0".repeat(40)) {
    throw new Error("No v* release tag and no valid base commit in the workflow event.");
  }
  try {
    git("cat-file", "-e", `${base}^{commit}`);
  } catch {
    git("fetch", "--quiet", "--no-tags", "--depth=1", "origin", base);
  }
  return base;
}

const tagFlag = process.argv.indexOf("--tag");
const tag = tagFlag === -1 ? newestReleaseTag() : process.argv[tagFlag + 1];
if (tagFlag !== -1 && !tag) throw new Error("--tag requires a release tag.");
if (tag) {
  try {
    git("rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`);
  } catch {
    git("fetch", "--quiet", "--no-tags", "--depth=1", "origin", `refs/tags/${tag}:refs/tags/${tag}`);
  }
}
const baseline = tag ? `refs/tags/${tag}` : workflowBase();
const label = tag ?? `workflow base ${baseline.slice(0, 12)}`;

const releasedFiles = new Map<string, string>();
for (const path of git("ls-tree", "--name-only", baseline, "--", `${MIGRATIONS_DIR}/`).split("\n").filter(Boolean)) {
  releasedFiles.set(path.slice(MIGRATIONS_DIR.length + 1), git("show", `${baseline}:${path}`));
}
const current = new Map(
  readdirSync(MIGRATIONS_DIR).map((file) => [file, readFileSync(join(MIGRATIONS_DIR, file), "utf8")]),
);

const problems = frozenMigrationProblems(current, { tag: label, files: releasedFiles });
if (problems.length > 0) {
  process.stderr.write(
    [
      `These migrations break the frozen-migration rules (compared with ${label}):`,
      ...problems.map((problem) => `- ${MIGRATIONS_DIR}/${problem}`),
      "",
      "See src/backend/AGENTS.md#frozen-migrations.",
      "",
    ].join("\n"),
  );
  process.exit(1);
}
const scope =
  releasedFiles.size > 0 ? `${releasedFiles.size} frozen files unchanged` : "no frozen files in the baseline yet";
process.stdout.write(`Migrations are frozen: ${label}, ${scope}.\n`);
