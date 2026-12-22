// Builds dist/framestrip.mcpb (the server with its dependencies, for one-click install) and
// dist/server.json (the entry for the MCP Registry, with the bundle's checksum in it).
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const repo = "https://github.com/lucianbudeanu/framestrip";
const description = "See a web animation as one image: frames, measured motion, and flicker or jumps marked.";
const stage = "dist/bundle";

rmSync("dist", { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
for (const f of ["bin", "src", "examples", "package.json", "pnpm-lock.yaml", "README.md", "LICENSE"]) cpSync(f, `${stage}/${f}`, { recursive: true });
// the exact versions from the lockfile, as plain folders (a zip has no symlinks)
execSync("pnpm install --prod --frozen-lockfile --ignore-scripts --ignore-workspace --config.node-linker=hoisted", { cwd: stage, stdio: "inherit" });
rmSync(`${stage}/pnpm-lock.yaml`);
rmSync(`${stage}/node_modules/.bin`, { recursive: true, force: true });

writeFileSync(`${stage}/manifest.json`, JSON.stringify({
  manifest_version: "0.3",
  name: pkg.name,
  display_name: "framestrip",
  version: pkg.version,
  description,
  author: { name: "Lucian Budeanu", url: "https://github.com/lucianbudeanu" },
  repository: { type: "git", url: `${repo}.git` },
  homepage: repo,
  support: `${repo}/issues`,
  license: pkg.license,
  server: { type: "node", entry_point: "bin/framestrip.js", mcp_config: { command: "node", args: ["${__dirname}/bin/framestrip.js", "mcp"] } },
  tools: [{ name: "capture_motion", description: "Captures one animation on a web page as a filmstrip, with measurements" }],
  compatibility: { runtimes: { node: pkg.engines.node } },
}, null, 2));

const file = "dist/framestrip.mcpb";
execSync(`npx -y @anthropic-ai/mcpb@2.1.2 pack ${stage} ${file}`, { stdio: "inherit" });

writeFileSync("dist/server.json", JSON.stringify({
  $schema: "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
  name: "io.github.lucianbudeanu/framestrip",
  title: "framestrip",
  description,
  version: pkg.version,
  websiteUrl: repo,
  repository: { url: repo, source: "github" },
  packages: [{
    registryType: "mcpb",
    identifier: `${repo}/releases/download/v${pkg.version}/framestrip.mcpb`,
    fileSha256: createHash("sha256").update(readFileSync(file)).digest("hex"),
    transport: { type: "stdio" },
  }],
}, null, 2));
console.log(`${file}  ${(statSync(file).size / 1e6).toFixed(1)} MB`);
