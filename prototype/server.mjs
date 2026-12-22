import { fileFormat, parseRolemodel } from "../src/documents.mjs";
import { build } from "esbuild";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export async function serve(port = 4173, path = process.env.ROLEMODEL_SYSTEM) {
  const system = path ? parseRolemodel(await readFile(path, "utf8"), fileFormat(path)) : null;
  const contents = JSON.stringify(system);
  if (path && system.document.kind !== "ruleset")
    throw new Error("Expected a Rolemodel ruleset in " + path);
  const result = await build({
    entryPoints: [fileURLToPath(new URL("./app.mjs", import.meta.url))],
    bundle: true,
    write: false,
    minify: true,
    plugins: [
      {
        name: "ruleset",
        setup(builder) {
          builder.onResolve({ filter: /^rolemodel:system$/ }, () => ({
            path: "system.json",
            namespace: "ruleset",
          }));
          builder.onLoad({ filter: /.*/, namespace: "ruleset" }, () => ({ contents, loader: "json" }));
        },
      },
    ],
  });
  const server = createServer(async (req, res) => {
    const files = {
      "/": ["text/html", "index.html"],
      "/style.css": ["text/css", "style.css"],
      "/app.js": ["text/javascript"],
    };
    const url = req.url.split("?")[0];
    if (!Object.hasOwn(files, url)) return res.writeHead(404).end();
    const [mime, file] = files[url];
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", mime + "; charset=utf-8");
    res.end(file ? await readFile(new URL(file, import.meta.url)) : result.outputFiles[0].contents);
  });
  await new Promise((ok, fail) => server.once("error", fail).listen(port, "127.0.0.1", ok));
  return server;
}
if (import.meta.main) {
  const server = await serve(Number(process.env.PORT ?? 4173));
  console.log("Rolemodel is running at http://127.0.0.1:" + server.address().port);
}
