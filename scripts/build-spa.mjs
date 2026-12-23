import { build } from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
let outDir = "dist-spa";

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--out") {
    const val = args[++i];
    if (!val) throw new Error("--out requires a directory path");
    outDir = val;
  } else {
    throw new Error(`Usage: node scripts/build-spa.mjs [--out <dir>]`);
  }
}

const resolvedOut = isAbsolute(outDir) ? outDir : resolve(process.cwd(), outDir);
const protoDir = fileURLToPath(new URL("../prototype/", import.meta.url));

await rm(resolvedOut, { recursive: true, force: true });
await mkdir(resolvedOut, { recursive: true });

await build({
  entryPoints: [join(protoDir, "app.mjs")],
  bundle: true,
  format: "esm",
  minify: true,
  outfile: join(resolvedOut, "app.js"),
});

await cp(join(protoDir, "index.html"), join(resolvedOut, "index.html"));
await cp(join(protoDir, "style.css"), join(resolvedOut, "style.css"));

console.log(`Built static SPA at ${resolvedOut}`);
