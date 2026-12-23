import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { markdown } from "../prototype/markdown.mjs";
import { stringifyRolemodel } from "./documents.mjs";
import { compilePackage, readPackageManifest } from "./packages.mjs";

const execFileAsync = promisify(execFile);
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function esc(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

function safeHref(url) {
  if (typeof url !== "string" || !url.trim()) return "";
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) || trimmed.startsWith("//")) return "";
  return trimmed;
}

function sha256(text) {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

function validateVersion(version) {
  if (typeof version !== "string" || !VERSION_RE.test(version) || version.includes("..")) {
    throw new Error(
      `Invalid site version "${version}". Use letters, numbers, dots, underscores, or hyphens (no path separators or "..").`,
    );
  }
  return version;
}

function normalizeSiteUrl(url) {
  if (!url) return undefined;
  if (!/^https?:\/\//i.test(url)) throw new Error(`siteUrl must be an http:// or https:// URL (got "${url}").`);
  return url.endsWith("/") ? url : url + "/";
}

function buildOpenLink(spaUrl, systemUrl) {
  if (!spaUrl || !systemUrl) return "";
  if (!/^https?:\/\//i.test(spaUrl)) return "";
  const target = new URL(spaUrl);
  target.searchParams.set("system", systemUrl);
  return target.href;
}

async function detectCommit(dir) {
  try {
    const { stdout } = await execFileAsync("git", ["-C", dir, "rev-parse", "HEAD"], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

async function readExistingIndex(dir) {
  if (!dir) return null;
  const indexPath = join(dir, "index.json");
  if (!existsSync(indexPath)) return null;
  const parsed = JSON.parse(await readFile(indexPath, "utf8"));
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.versions)) {
    throw new Error(`Invalid existing archive index at ${indexPath}`);
  }
  return parsed;
}

const SITE_CSS = `:root {
  color-scheme: light;
  --bg: #f6f2e9;
  --card: #fffdf8;
  --ink: #1f2421;
  --muted: #5b625a;
  --line: #d9d1c2;
  --accent: #2f5a44;
  --accent-ink: #ffffff;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  background: var(--bg);
  color: var(--ink);
  line-height: 1.55;
}
header, main, footer {
  width: min(920px, calc(100% - 32px));
  margin: 0 auto;
}
header {
  padding: 36px 0 18px;
  border-bottom: 1px solid var(--line);
}
.eyebrow {
  font-size: 12px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--muted);
  margin: 0 0 8px;
}
h1 {
  margin: 0 0 8px;
  font-size: clamp(28px, 5vw, 40px);
  line-height: 1.15;
}
.lead { margin: 0; color: var(--muted); max-width: 65ch; }
.card {
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 20px;
  margin: 22px 0;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin: 14px 0 8px;
}
.btn {
  display: inline-block;
  padding: 8px 14px;
  border-radius: 999px;
  border: 1px solid var(--line);
  color: var(--ink);
  text-decoration: none;
  font-weight: 600;
  font-size: 14px;
  background: #fff;
}
.btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-ink);
}
code, pre {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 13px;
}
pre {
  background: #f0ebe0;
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 12px;
  overflow-x: auto;
  margin: 8px 0;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
}
th, td {
  text-align: left;
  padding: 10px 8px;
  border-bottom: 1px solid var(--line);
  vertical-align: top;
}
.table-wrap { overflow-x: auto; }
.meta { color: var(--muted); font-size: 14px; margin: 6px 0; }
.markdown h1, .markdown h2, .markdown h3 { margin-top: 1.1em; margin-bottom: 0.4em; }
.markdown p { margin: 0.6em 0; }
.markdown ul, .markdown ol { padding-left: 1.4em; }
footer {
  padding: 18px 0 40px;
  color: var(--muted);
  font-size: 13px;
  border-top: 1px solid var(--line);
  margin-top: 28px;
}
a { color: var(--accent); }
`;

function renderSources(sources) {
  if (!sources.length) return "";
  const items = sources
    .map((s) => {
      const link = safeHref(s.url);
      const name = link ? `<a href="${esc(link)}">${esc(s.title)}</a>` : esc(s.title);
      const version = s.version ? ` · ${esc(s.version)}` : "";
      const attribution = s.license?.attribution ? `<div class="meta">${esc(s.license.attribution)}</div>` : "";
      return `<li><strong>${name}</strong>${version}${attribution}</li>`;
    })
    .join("");
  return `<section class="card"><h2>Sources &amp; License</h2><ul>${items}</ul></section>`;
}

function renderVersionPage(index, entry, manifest, notesHtml) {
  const openHref = buildOpenLink(index.spaUrl, index.siteUrl ? new URL(entry.version + "/", index.siteUrl).href : undefined);
  const title = `${index.title} · ${entry.version}`;
  const commitLine = manifest.commit ? ` · Commit <code>${esc(manifest.commit.slice(0, 12))}</code>` : "";
  const publishedLine = manifest.publishedAt ? `Published ${esc(manifest.publishedAt.slice(0, 10))}` : "";
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>${esc(title)}</title>
    <link rel="stylesheet" href="../style.css" />
  </head>
  <body>
    <header>
      <p class="eyebrow"><a href="../index.html">← ${esc(index.title)}</a></p>
      <h1>${esc(entry.version)}</h1>
      <p class="meta">${publishedLine}${commitLine} · Rolemodel ${esc(manifest.rolemodelVersion)}</p>
    </header>
    <main>
      <section class="card">
        <h2>Downloads</h2>
        <div class="actions">
          ${openHref ? `<a class="btn primary" href="${esc(openHref)}">Open in Rolemodel</a>` : ""}
          <a class="btn" href="${esc(manifest.json)}">Download JSON</a>
          <a class="btn" href="${esc(manifest.yaml)}">Download YAML</a>
          <a class="btn" href="manifest.json">Manifest</a>
        </div>
        <p class="meta">JSON integrity: <code>${esc(manifest.integrity.json)}</code></p>
        <p class="meta">YAML integrity: <code>${esc(manifest.integrity.yaml)}</code></p>
      </section>
      ${notesHtml ? `<section class="card"><h2>Release notes</h2>${notesHtml}</section>` : ""}
      ${renderSources(manifest.sources)}
    </main>
    <footer>
      <p>System ID: <code>${esc(manifest.systemRef)}</code> · Document ID: <code>${esc(manifest.documentId)}</code></p>
    </footer>
  </body>
</html>
`;
}

function renderIndexPage(index, homeHtml, currentSources) {
  const latestEntry = index.versions.find((v) => v.version === index.latest) ?? index.versions[0];
  const openHref = buildOpenLink(index.spaUrl, index.siteUrl);
  const installSnippets = [];
  if (index.siteUrl) installSnippets.push(index.siteUrl);
  if (index.module && latestEntry) installSnippets.push(`${index.module}@${latestEntry.version}`);
  const rows = index.versions
    .map((v) => {
      const badge = v.version === index.latest ? " <strong>(latest)</strong>" : "";
      const date = v.publishedAt ? esc(v.publishedAt.slice(0, 10)) : "—";
      const commit = v.commit ? `<code>${esc(v.commit.slice(0, 8))}</code>` : "—";
      return `<tr>
        <td><a href="${esc(safeHref(v.page))}">${esc(v.version)}</a>${badge}</td>
        <td>${date}</td>
        <td>${commit}</td>
        <td><a href="${esc(safeHref(v.json))}">JSON</a> · <a href="${esc(safeHref(v.yaml))}">YAML</a></td>
      </tr>`;
    })
    .join("");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>${esc(index.title)}</title>
    <link rel="stylesheet" href="style.css" />
  </head>
  <body>
    <header>
      <p class="eyebrow">Rolemodel rules pack</p>
      <h1>${esc(index.title)}</h1>
      ${index.summary ? `<p class="lead">${esc(index.summary)}</p>` : ""}
    </header>
    <main>
      ${
        latestEntry
          ? `<section class="card">
        <h2>Latest release · ${esc(latestEntry.version)}</h2>
        <div class="actions">
          ${openHref ? `<a class="btn primary" href="${esc(openHref)}">Open in Rolemodel</a>` : ""}
          <a class="btn" href="${esc(safeHref(latestEntry.json))}">Download JSON</a>
          <a class="btn" href="${esc(safeHref(latestEntry.yaml))}">Download YAML</a>
          <a class="btn" href="${esc(safeHref(latestEntry.page))}">Release page</a>
        </div>
        ${
          installSnippets.length
            ? `<p class="meta">Paste into Rolemodel SPA or <code>rolemodel.yaml</code>:</p><pre>${esc(installSnippets.join("\n"))}</pre>`
            : ""
        }
      </section>`
          : ""
      }
      ${homeHtml ? `<section class="card">${homeHtml}</section>` : ""}
      <section class="card">
        <h2>Version archive</h2>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Version</th><th>Published</th><th>Commit</th><th>Files</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </section>
      ${renderSources(currentSources)}
    </main>
    <footer>
      <p>System ID: <code>${esc(index.systemRef)}</code> · Catalog: <a href="index.json">index.json</a></p>
    </footer>
  </body>
</html>
`;
}

export async function buildSite(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  if (!options.target) throw new Error("buildSite requires target");
  const version = validateVersion(options.version);
  if (!options.outDir) throw new Error("buildSite requires outDir");
  const outDir = isAbsolute(options.outDir) ? options.outDir : resolve(cwd, options.outDir);
  const archiveDir = options.archiveDir
    ? isAbsolute(options.archiveDir)
      ? options.archiveDir
      : resolve(cwd, options.archiveDir)
    : outDir;

  const pkgManifest = await readPackageManifest(options.target, { cwd });
  const doc = await compilePackage(options.target, {
    cwd,
    offline: options.offline,
    cacheDir: options.cacheDir,
    replace: options.replace,
    remoteUrl: options.remoteUrl,
  });
  if (doc.document.kind !== "ruleset") {
    throw new Error(`Expected a Rolemodel ruleset (got "${doc.document.kind}").`);
  }

  const jsonText = stringifyRolemodel(doc, "json");
  const yamlText = stringifyRolemodel(doc, "yaml");
  const integrity = {
    json: sha256(jsonText),
    yaml: sha256(yamlText),
  };

  const sources = Object.values(doc.rules.sources ?? {}).map((s) => ({
    id: s.id,
    title: s.title,
    version: s.version,
    ...(s.publisher && { publisher: s.publisher }),
    ...(s.author && { author: s.author }),
    ...(s.url && { url: s.url }),
    license: s.license,
  }));

  const siteCfg = pkgManifest?.site ?? {};
  const systemDef = doc.rules.definitions?.[doc.document.systemRef];
  const title = options.title ?? siteCfg.title ?? systemDef?.name ?? doc.document.id;
  const summary = options.summary ?? siteCfg.summary ?? systemDef?.presentation?.summary ?? "";
  const spaUrl = options.spaUrl ?? siteCfg.spaUrl;
  const siteUrl = normalizeSiteUrl(options.siteUrl ?? siteCfg.url);
  if (spaUrl && !/^https?:\/\//i.test(spaUrl)) {
    throw new Error(`spaUrl must be an http:// or https:// URL (got "${spaUrl}").`);
  }

  const homePath = options.home
    ? isAbsolute(options.home)
      ? options.home
      : resolve(cwd, options.home)
    : siteCfg.home && pkgManifest?.pkgDir
      ? resolve(pkgManifest.pkgDir, siteCfg.home)
      : undefined;
  let homeMarkdown = "";
  if (homePath) {
    if (!existsSync(homePath)) throw new Error(`Home markdown file not found: ${homePath}`);
    homeMarkdown = await readFile(homePath, "utf8");
  }

  let notesMarkdown = "";
  if (options.notes) {
    const notesPath = isAbsolute(options.notes) ? options.notes : resolve(cwd, options.notes);
    if (!existsSync(notesPath)) throw new Error(`Release notes file not found: ${notesPath}`);
    notesMarkdown = await readFile(notesPath, "utf8");
  }

  const existingIndex = await readExistingIndex(archiveDir);
  const existingVersions = existingIndex?.versions ?? [];

  await mkdir(outDir, { recursive: true });
  if (archiveDir !== outDir && existingIndex) {
    for (const prev of existingVersions) {
      if (prev.version === version) continue;
      if (!VERSION_RE.test(prev.version) || prev.version.includes("..")) continue;
      const srcDir = join(archiveDir, prev.version);
      const dstDir = join(outDir, prev.version);
      if (existsSync(srcDir)) {
        await rm(dstDir, { recursive: true, force: true });
        await cp(srcDir, dstDir, { recursive: true });
      }
    }
  }

  const commit =
    options.commit ??
    (await detectCommit(pkgManifest?.pkgDir ?? (existsSync(resolve(cwd, options.target)) ? resolve(cwd, options.target) : cwd)));
  const publishedAt = options.publishedAt ?? new Date().toISOString();

  const manifest = {
    schemaVersion: 1,
    version,
    publishedAt,
    ...(commit && { commit }),
    ...(pkgManifest?.modulePath && { module: pkgManifest.modulePath }),
    systemRef: doc.document.systemRef,
    documentId: doc.document.id,
    rolemodelVersion: doc.rolemodelVersion,
    json: "ruleset.rolemodel.json",
    yaml: "ruleset.rolemodel.yaml",
    integrity,
    ...(notesMarkdown && { notes: notesMarkdown }),
    sources,
  };

  const entry = {
    version,
    publishedAt,
    ...(commit && { commit }),
    json: `${version}/ruleset.rolemodel.json`,
    yaml: `${version}/ruleset.rolemodel.yaml`,
    manifest: `${version}/manifest.json`,
    page: `${version}/index.html`,
    integrity,
    sources,
  };

  const markLatest = options.markLatest !== false;
  const remaining = existingVersions.filter((v) => v.version !== version);
  const versions = markLatest ? [entry, ...remaining] : [...remaining, entry];
  const latest = markLatest ? version : existingIndex?.latest && remaining.some((v) => v.version === existingIndex.latest) ? existingIndex.latest : version;

  const index = {
    schemaVersion: 1,
    ...(pkgManifest?.modulePath && { module: pkgManifest.modulePath }),
    title,
    ...(summary && { summary }),
    systemRef: doc.document.systemRef,
    documentId: doc.document.id,
    rolemodelVersion: doc.rolemodelVersion,
    latest,
    ...(siteUrl && { siteUrl }),
    ...(spaUrl && { spaUrl }),
    versions,
  };

  const versionDir = join(outDir, version);
  await mkdir(versionDir, { recursive: true });
  await writeFile(join(versionDir, "ruleset.rolemodel.json"), jsonText, "utf8");
  await writeFile(join(versionDir, "ruleset.rolemodel.yaml"), yamlText, "utf8");
  await writeFile(join(versionDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  await writeFile(
    join(versionDir, "index.html"),
    renderVersionPage(index, entry, manifest, notesMarkdown ? markdown(notesMarkdown) : ""),
    "utf8",
  );

  await writeFile(join(outDir, "style.css"), SITE_CSS, "utf8");
  await writeFile(join(outDir, "index.json"), JSON.stringify(index, null, 2) + "\n", "utf8");
  await writeFile(
    join(outDir, "index.html"),
    renderIndexPage(index, homeMarkdown ? markdown(homeMarkdown) : "", sources),
    "utf8",
  );

  return { outDir, version, index, manifest };
}
