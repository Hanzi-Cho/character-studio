import { build } from "esbuild";
import { mkdir, copyFile, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const target = resolve(process.argv[2] ?? "../character-studio-public-ai");
await mkdir(resolve(target, "worker"), { recursive: true });
await mkdir(resolve(target, "drizzle"), { recursive: true });
await build({
  entryPoints: ["server/PublicAiGateway.ts"],
  bundle: true,
  outfile: resolve(target, "worker/index.js"),
  platform: "browser",
  format: "esm",
  target: ["es2022"],
  minify: true,
  legalComments: "eof",
  sourcemap: false,
});
await copyFile(
  "public-ai/drizzle/0000_public_ai_quota.sql",
  resolve(target, "drizzle/0000_public_ai_quota.sql"),
);
const sourceManifest = resolve(target, ".openai/hosting.json");
const manifest = JSON.parse(await readFile(sourceManifest, "utf8"));
await writeFile(
  sourceManifest,
  JSON.stringify({ ...manifest, d1: "DB", r2: null }, null, 2) + "\n",
);
console.log(`Built public AI worker into ${target}; no credentials included`);
