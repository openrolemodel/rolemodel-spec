import { compilePackage } from "../src/packages.mjs";
import { build } from "esbuild";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

function escAttr(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

export async function serve(port = 4173, path = process.env.ROLEMODEL_SYSTEM, options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const system = path
    ? await compilePackage(path, {
        cwd,
        cacheDir: options.cacheDir,
        remoteUrl: options.remoteUrl,
        replace: options.replace,
        offline: options.offline,
      })
    : null;
  if (path && system.document.kind !== "ruleset") {
    throw new Error("Expected a Rolemodel ruleset in " + path);
  }
  const contents = system ? JSON.stringify(system) : null;
  const result = await build({
    entryPoints: [fileURLToPath(new URL("./app.mjs", import.meta.url))],
    bundle: true,
    format: "esm",
    write: false,
    minify: true,
  });
  const server = createServer(async (req, res) => {
    const parsedUrl = new URL(req.url, "http://127.0.0.1");
    const pathname = parsedUrl.pathname;
    res.setHeader("Cache-Control", "no-store");

    if (pathname === "/api/system.json") {
      if (!contents) return res.writeHead(404).end();
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(contents);
    }

    if (pathname === "/api/compile") {
      const target = parsedUrl.searchParams.get("target");
      if (!target) {
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({ error: "Missing target parameter." }));
      }
      try {
        const compiled = await compilePackage(target, {
          cwd,
          cacheDir: options.cacheDir,
          remoteUrl: options.remoteUrl,
          replace: options.replace,
          offline: options.offline,
        });
        if (compiled.document.kind !== "ruleset") {
          throw new Error(`Expected a Rolemodel ruleset in ${target}`);
        }
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        return res.end(JSON.stringify(compiled));
      } catch (error) {
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({ error: error.message }));
      }
    }

    const files = {
      "/": ["text/html", "index.html"],
      "/style.css": ["text/css", "style.css"],
      "/app.js": ["text/javascript"],
    };
    if (!Object.hasOwn(files, pathname)) return res.writeHead(404).end();
    const [mime, file] = files[pathname];
    res.setHeader("Content-Type", mime + "; charset=utf-8");
    if (pathname === "/") {
      const html = await readFile(new URL(file, import.meta.url), "utf8");
      const metas = ['    <meta name="rolemodel-api" content="/api/compile" />'];
      if (contents) metas.push('    <meta name="rolemodel-preload" content="/api/system.json" />');
      if (options.rawBase) {
        metas.push(`    <meta name="rolemodel-raw-base" content="${escAttr(options.rawBase)}" />`);
      }
      return res.end(html.replace("</head>", `${metas.join("\n")}\n  </head>`));
    }
    res.end(file ? await readFile(new URL(file, import.meta.url)) : result.outputFiles[0].contents);
  });
  await new Promise((ok, fail) => server.once("error", fail).listen(port, "127.0.0.1", ok));
  return server;
}
if (import.meta.main) {
  const server = await serve(Number(process.env.PORT ?? 4173));
  console.log("Rolemodel is running at http://127.0.0.1:" + server.address().port);
}
