import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Use emitted bytes, so type-only and tree-shaken inputs are not credited as
// distributed code. The last node_modules component resolves pnpm's store layout.
export async function writeBundleNotices(output, manifests) {
  const roots = new Set();
  for (const manifest of manifests) {
    for (const chunk of Object.values(manifest.outputs)) {
      for (const [file, { bytesInOutput }] of Object.entries(chunk.inputs)) {
        if (!bytesInOutput) continue;
        const path = file.replaceAll("\\", "/");
        const parts = path.split("/");
        const start = parts.lastIndexOf("node_modules") + 1;
        if (!start) continue;
        const end = start + (parts[start].startsWith("@") ? 2 : 1);
        roots.add(parts.slice(0, end).join("/"));
      }
    }
  }
  const entries = [];
  for (const root of [...roots].sort()) {
    const { name, version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    const files = (await readdir(root, { withFileTypes: true }))
      .filter(entry => entry.isFile() && /^(licen[cs]e|copying|notice)(?:$|[.-])/i.test(entry.name))
      .map(entry => entry.name).sort();
    if (!files.some(file => /^(licen[cs]e|copying)(?:$|[.-])/i.test(file))) {
      throw new Error(`Missing bundled dependency license: ${name}@${version}`);
    }
    for (const file of files) {
      const notice = await readFile(join(root, file), "utf8");
      if (!notice.trim()) throw new Error(`Empty notice: ${name}@${version}/${file}`);
      entries.push(`${name}@${version} — ${file}\n\n${notice}`);
    }
  }
  const heading = "Third-party notices for dependencies in the browser bundles";
  await writeFile(join(output, "THIRD_PARTY_NOTICES.txt"), [heading, ...entries].join("\n\n"));
}
