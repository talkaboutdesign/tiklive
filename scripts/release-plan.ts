// Run before installing dependencies. Only job outputs go to stdout.
import { $ } from "bun";

const latest = (
  await $`git for-each-ref --merged=HEAD --count=1 --sort=-v:refname --format='%(refname:strip=2)' 'refs/tags/v*-nightly.*'`.text()
).trim();
const stable = latest.split("-")[0]!;
const promoted = stable && (await $`git tag --list ${stable}`.text()).trim();

if (process.env.CHANNEL === "stable") {
  if (!latest) throw new Error("No nightly to promote.");
  if (promoted) throw new Error(`${latest} was already released as ${stable}.`);
  console.log(`promote=${latest}`);
} else if (await needsNightly()) {
  console.log("nightly=true");
} else {
  console.error("No new tiklive changeset to publish.");
}

async function needsNightly(): Promise<boolean> {
  // A rerun of an old push must never move the nightly tag backwards.
  if ((await $`git tag --contains HEAD --list 'v*-nightly.*'`.text()).trim()) return false;

  // Only consider changesets from this push. Manual retries have no push range.
  const before = process.env.BEFORE;
  const pushed = before && !/^0+$/.test(before) ? await changesetsSince(before) : undefined;
  // Stable consumes the previous changesets, so their filenames can be reused.
  for (const path of await changesetsSince(promoted || latest)) {
    if (pushed && !pushed.has(path)) continue;
    const text = await Bun.file(path).text();
    const header = /^---\r?\n([\s\S]*?)^---\s*$/m.exec(text)?.[1];
    if (!header) continue;
    const bumps = Bun.YAML.parse(header) as { tiklive?: string } | null;
    if (bumps?.tiklive && ["patch", "minor", "major"].includes(bumps.tiklive)) return true;
  }
  return false;
}

async function changesetsSince(ref: string): Promise<Set<string>> {
  const paths = [":(glob).changeset/*.md", ":(exclude).changeset/README.md"];
  const files = ref
    ? await $`git diff --name-only -z --diff-filter=AM ${ref} HEAD -- ${paths}`.text()
    : await $`git ls-files -z -- ${paths}`.text();
  return new Set(files.split("\0").filter(Boolean));
}
