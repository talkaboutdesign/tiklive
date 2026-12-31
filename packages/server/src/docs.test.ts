import { describe, expect, it } from "@effect/vitest";
import { LIVE_EVENT_TYPES, PROTOCOL_VERSION } from "@tiklive/contracts";
import { readdirSync, readFileSync } from "node:fs";
import pkg from "../package.json" with { type: "json" };

const root = new URL("../../../", import.meta.url);
const read = (file: string) => readFileSync(new URL(file, root), "utf8");

/** A row can group several names, such as `follow` / `share` / `join`. */
const firstColumn = (file: string, header: string) => {
  const table = read(file)
    .split(/\r?\n\r?\n/)
    .find((block) => block.startsWith(`| ${header} `));
  if (!table) throw new Error(`Missing ${header} table in ${file}`);
  return table
    .split("\n")
    .slice(2)
    .flatMap((row) => Array.from((row.split("|")[1] ?? "").matchAll(/`([^`]+)`/g), (match) => match[1]))
    .sort();
};

describe("documentation", () => {
  it("lists the protocol version and all event types", () => {
    expect(read("docs/PROTOCOL.md")).toContain(`Current protocol version: **${PROTOCOL_VERSION}**`);
    for (const file of ["docs/PROTOCOL.md", "docs/user/library.md"]) {
      expect(firstColumn(file, "`type`"), file).toEqual([...LIVE_EVENT_TYPES].sort());
    }
  });

  it("lists the published exports in both READMEs", () => {
    const imports = Object.keys(pkg.exports)
      .map((path) => pkg.name + path.slice(1))
      .sort();
    for (const file of ["README.md", "packages/server/README.md"]) {
      expect(firstColumn(file, "Import"), file).toEqual(imports);
    }
  });

  it("documents each OBS overlay", () => {
    const files = readdirSync(new URL("examples/overlays/overlays/", root)).filter((name) =>
      name.endsWith(".html"),
    );
    const paths = files.map((name) => `overlays/${name}`).sort();
    expect(firstColumn("examples/overlays/README.md", "File")).toEqual(paths);
    for (const file of ["README.md", "docs/user/overlays.md"]) {
      const doc = read(file);
      for (const path of paths) expect(doc, file).toContain(`/${path}`);
    }
  });
});
