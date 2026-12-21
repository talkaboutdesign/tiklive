/**
 * Installs the packed `tiklive` package the way users get it, then checks that it works on Node:
 * every public entry point imports, `tiklive --version` prints the version, and the server starts
 * on Node and on Bun and serves the health check, the browser client and the dashboard.
 *
 *   bun run build && bun scripts/smoke-package.ts
 *
 * Needs `node` and `npm` on the PATH (and Bun, which runs this script). Never contacts TikTok.
 */
import { $ } from "bun";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const serverDir = join(root, "packages", "server");
const manifest = JSON.parse(readFileSync(join(serverDir, "package.json"), "utf8")) as {
  version: string;
  peerDependencies: Record<string, string>;
};
// Library entry points that load on Node. `tiklive/bun` needs Bun, and `tiklive/tiklive.js` is a browser file.
const ENTRY_POINTS = [
  "tiklive",
  "tiklive/core",
  "tiklive/contracts",
  "tiklive/client",
  "tiklive/testing",
  "tiklive/node",
];

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address ? resolve(address.port) : reject()));
    });
  });

async function checkServer(runtime: string, cwd: string, dataDir: string) {
  const port = await freePort();
  const server = spawn(
    runtime,
    ["node_modules/.bin/tiklive", "--port", String(port), "--data-dir", dataDir],
    {
      cwd,
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
  try {
    const base = `http://127.0.0.1:${port}`;
    let health: Response | undefined;
    for (let i = 0; i < 50 && !health?.ok; i++) {
      await Bun.sleep(200);
      health = await fetch(`${base}/api/health`).catch(() => undefined);
    }
    if (!health?.ok) throw new Error(`${runtime}: the server never answered /api/health`);
    const body = (await health.json()) as { ok?: boolean };
    if (body.ok !== true) throw new Error(`${runtime}: /api/health returned ${JSON.stringify(body)}`);
    for (const path of ["/tiklive.js", "/"]) {
      const res = await fetch(`${base}${path}`);
      if (!res.ok) throw new Error(`${runtime}: GET ${path} returned HTTP ${res.status}`);
    }
    console.log(`${runtime}: server answered /api/health, /tiklive.js and /`);
  } finally {
    server.kill();
  }
}

const work = mkdtempSync(join(tmpdir(), "tiklive-smoke-"));
try {
  await $`bun pm pack --destination ${work}`.cwd(serverDir).quiet();
  const tarball = readdirSync(work).find((file) => file.endsWith(".tgz"));
  if (!tarball) throw new Error("bun pm pack produced no tarball");

  const app = join(work, "app");
  await $`mkdir -p ${app}`;
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "smoke", private: true, type: "module" }));
  await $`npm install --no-audit --no-fund ${join(work, tarball)} effect@${manifest.peerDependencies.effect}`
    .cwd(app)
    .quiet();
  console.log(`installed ${tarball}`);

  for (const entry of ENTRY_POINTS) {
    await $`node --input-type=module -e ${`await import(${JSON.stringify(entry)})`}`.cwd(app).quiet();
  }
  console.log(`imported ${ENTRY_POINTS.join(", ")}`);

  const version = (await $`node node_modules/.bin/tiklive --version`.cwd(app).text()).trim();
  if (!version.includes(manifest.version)) throw new Error(`--version printed "${version}"`);
  console.log(`tiklive --version: ${version}`);

  // `npx tiklive` runs the bin on Node, `bunx tiklive` on Bun. They use different HTTP servers.
  for (const runtime of ["node", "bun"]) {
    await checkServer(runtime, app, join(work, `data-${runtime}`));
  }
  console.log("package smoke test passed");
} finally {
  rmSync(work, { recursive: true, force: true });
}
