import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { markdown } from "./markdown.mjs";
import { stringifyRolemodel } from "./documents.mjs";
import { mapDocument } from "./formula-fields.mjs";
import { validate } from "./library.mjs";
import { applyLocaleOverlay, listLocaleTags } from "./locales.mjs";
import { compilePackage, readPackageManifest } from "./packages.mjs";

const icons = {
  logo: '<path d="M24 2 44 13v22L24 46 4 35V13ZM24 2 11 30h26ZM4 13l20 4 20-4M24 46V30M4 35l7-5m26 0 7 5M11 30l13-13 13 13"/>',
  save: '<path d="M24 5v26m-10-9 10 10 10-10M6 31v9h36v-9"/>',
};
function icon(name, size = 24) {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="${size < 25 ? 3.5 : 2.4}" stroke-linejoin="round" stroke-linecap="round">${icons[name] ?? icons.logo}</svg>`;
}

const execFileAsync = promisify(execFile);
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const HEX_COLOR_RE = /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i;
const DEFAULT_ACCENT = "#1d5146";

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

function renderSiteMarkdown(source) {
  // markdown() escapes all HTML first, so only explicit http(s) links are promoted.
  return markdown(source).replace(
    /\[([^\]\n<>]+)\]\((https?:\/\/[^\s"'<>()]+)\)/g,
    '<a href="$2" rel="noopener noreferrer">$1</a>',
  );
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

function buildSiteCss(accent) {
  return `:root {
  color-scheme: light;
  --ink: #193b35;
  --pine: #143d36;
  --accent: ${accent};
  --accent-ink: #fffdf6;
  --paper: #fffdf6;
  --bg: #f6f3ea;
  --line: #d8d3c4;
  --muted: #62685f;
  --gold: #92652f;
  --gold-soft: #bd985c;
  --gold-pale: #edd19e;
  --serif: Georgia, "Times New Roman", serif;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100vh;
  color: var(--ink);
  font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  background:
    radial-gradient(ellipse at 50% 18%, #fffdf7, transparent 80%),
    linear-gradient(105deg, #f3f1e7, #f8f4ea);
}
a { color: var(--accent); text-underline-offset: 2px; }
a:hover { text-decoration-thickness: 2px; }
.wrap {
  width: min(1080px, 92%);
  margin: 0 auto;
}
.hero {
  background: var(--pine);
  color: #fffdf0;
  border-bottom: 3px solid var(--gold-soft);
  padding: 28px 0 34px;
}
.hero-top {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 18px;
}
.hero-top svg {
  color: #e7c58b;
  flex-shrink: 0;
}
.eyebrow {
  margin: 0;
  text-transform: uppercase;
  font: 650 11px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  letter-spacing: 1.6px;
  color: var(--gold-pale);
}
.eyebrow a {
  color: var(--gold-pale);
  text-decoration: none;
}
.eyebrow a:hover { text-decoration: underline; }
.hero-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 16px;
}
h1 {
  margin: 0;
  font: 700 clamp(30px, 5vw, 44px)/1.12 var(--serif);
  letter-spacing: -0.6px;
  color: #fffdf0;
}
.version-pill {
  display: inline-flex;
  align-items: center;
  padding: 4px 11px;
  border-radius: 999px;
  border: 1px solid #edd19e80;
  background: #ffffff14;
  color: var(--gold-pale);
  font: 650 12px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace;
}
.lead {
  margin: 12px 0 0;
  color: #e4e8de;
  font-size: 16px;
  max-width: 62ch;
}
main {
  padding: 28px 0 18px;
}
.grid {
  display: grid;
  gap: 22px;
  align-items: start;
}
@media (min-width: 860px) {
  .grid {
    grid-template-columns: minmax(0, 1fr) 320px;
    gap: 26px;
  }
  .release-card {
    position: sticky;
    top: 22px;
  }
}
.stack {
  display: grid;
  gap: 22px;
  min-width: 0;
}
.card {
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 22px 24px;
  box-shadow: 0 8px 28px -22px #143d3680;
  min-width: 0;
}
.release-card {
  border-top: 3px solid var(--accent);
}
.kicker {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 0 10px;
  text-transform: uppercase;
  font: 650 11px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  letter-spacing: 1.5px;
  color: var(--gold);
}
.kicker i {
  height: 1px;
  background: var(--line);
  flex: 1;
}
h2 {
  margin: 0 0 10px;
  font: 700 22px/1.25 var(--serif);
  color: var(--ink);
}
.release-version {
  font: 700 26px/1.15 var(--serif);
  margin: 0 0 4px;
  overflow-wrap: anywhere;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin: 16px 0 10px;
}
.release-card .actions {
  flex-direction: column;
}
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 10px 16px;
  border-radius: 8px;
  border: 1px solid var(--line);
  color: var(--ink);
  text-decoration: none;
  font-weight: 650;
  font-size: 14px;
  background: #fff;
  transition: background 0.15s, border-color 0.15s, box-shadow 0.15s;
}
.btn:hover {
  border-color: var(--accent);
  background: #f6f2e8;
}
.btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-ink);
}
.btn.primary:hover {
  filter: brightness(1.08);
}
code, pre {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 13px;
}
code {
  background: #efeadc;
  padding: 1px 5px;
  border-radius: 4px;
}
pre {
  background: #f1ecdf;
  border: 1px solid var(--line);
  border-left: 3px solid var(--gold-soft);
  border-radius: 8px;
  padding: 12px 14px;
  overflow-x: auto;
  margin: 8px 0 0;
  line-height: 1.5;
}
.table-wrap { overflow-x: auto; }
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
}
th {
  text-align: left;
  padding: 8px 10px 10px 0;
  border-bottom: 2px solid var(--line);
  text-transform: uppercase;
  font-size: 11px;
  letter-spacing: 1.2px;
  color: var(--muted);
}
td {
  text-align: left;
  padding: 12px 10px 12px 0;
  border-bottom: 1px solid var(--line);
  vertical-align: middle;
}
tr:last-child td { border-bottom: none; }
.badge {
  display: inline-block;
  margin-left: 6px;
  padding: 2px 7px;
  border-radius: 999px;
  background: #f3e8d2;
  color: var(--gold);
  border: 1px solid #d9bf8e;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.6px;
}
.meta {
  color: var(--muted);
  font-size: 13.5px;
  margin: 6px 0;
  overflow-wrap: anywhere;
}
.checksums {
  display: grid;
  gap: 8px;
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--line);
}
.sources {
  list-style: none;
  padding: 0;
  margin: 10px 0 0;
  display: grid;
  gap: 12px;
}
.sources li {
  padding-bottom: 12px;
  border-bottom: 1px solid var(--line);
}
.sources li:last-child {
  padding-bottom: 0;
  border-bottom: none;
}
.markdown h1, .markdown h2, .markdown h3 {
  font-family: var(--serif);
  margin: 1.1em 0 0.45em;
  color: var(--ink);
}
.markdown > :first-child { margin-top: 0; }
.markdown > :last-child { margin-bottom: 0; }
.markdown p { margin: 0.65em 0; }
.markdown ul, .markdown ol { padding-left: 1.35em; margin: 0.6em 0; }
footer {
  margin-top: 28px;
  padding: 18px 0 42px;
  border-top: 1px solid var(--line);
  color: var(--muted);
  font-size: 13px;
}
footer p { margin: 0; }
@media (max-width: 520px) {
  .card { padding: 18px; }
  .hero { padding: 22px 0 26px; }
}
`;
}

function renderSources(sources) {
  if (!sources.length) return "";
  const items = sources
    .map((s) => {
      const link = safeHref(s.url);
      const name = link ? `<a href="${esc(link)}" rel="noopener noreferrer">${esc(s.title)}</a>` : esc(s.title);
      const version = s.version ? ` <span class="meta">· ${esc(s.version)}</span>` : "";
      const attribution = s.license?.attribution ? `<div class="meta">${esc(s.license.attribution)}</div>` : "";
      return `<li><strong>${name}</strong>${version}${attribution}</li>`;
    })
    .join("");
  return `<section class="card"><p class="kicker">Attribution<i></i></p><h2>Sources &amp; License</h2><ul class="sources">${items}</ul></section>`;
}

function renderVersionPage(index, entry, manifest, notesHtml, hasCustomCss) {
  const openHref = buildOpenLink(index.spaUrl, index.siteUrl ? new URL(entry.version + "/", index.siteUrl).href : undefined);
  const title = `${index.title} · ${entry.version}`;
  const commitLine = manifest.commit ? ` · Commit <code>${esc(manifest.commit.slice(0, 12))}</code>` : "";
  const publishedLine = manifest.publishedAt ? `Published ${esc(manifest.publishedAt.slice(0, 10))}` : "";
  const primaryBtn = openHref
    ? `<a class="btn primary" href="${esc(openHref)}">Open in Rolemodel</a><a class="btn" href="${esc(manifest.json)}">${icon("save", 16)}Download JSON</a>`
    : `<a class="btn primary" href="${esc(manifest.json)}">${icon("save", 16)}Download JSON</a>`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>${esc(title)}</title>
    <link rel="stylesheet" href="../style.css" />
    ${hasCustomCss ? '<link rel="stylesheet" href="../custom.css" />' : ""}
  </head>
  <body>
    <header class="hero">
      <div class="wrap">
        <div class="hero-top">
          ${icon("logo", 28)}
          <p class="eyebrow"><a href="../index.html">← ${esc(index.title)}</a></p>
        </div>
        <div class="hero-title">
          <h1>${esc(entry.version)}</h1>
          ${entry.version === index.latest ? '<span class="version-pill">latest</span>' : ""}
        </div>
        <p class="lead">${publishedLine}${commitLine} · Rolemodel ${esc(manifest.rolemodelVersion)}</p>
      </div>
    </header>
    <main class="wrap">
      <div class="stack">
        <section class="card">
          <p class="kicker">Artifacts<i></i></p>
          <h2>Downloads</h2>
          <div class="actions">
            ${primaryBtn}
            <a class="btn" href="${esc(manifest.yaml)}">Download YAML</a>
            <a class="btn" href="manifest.json">Manifest</a>
          </div>
          <div class="checksums">
            <p class="meta">JSON integrity: <code>${esc(manifest.integrity.json)}</code></p>
            <p class="meta">YAML integrity: <code>${esc(manifest.integrity.yaml)}</code></p>
          </div>
        </section>
        ${notesHtml ? `<section class="card"><p class="kicker">Changelog<i></i></p><h2>Release notes</h2>${notesHtml}</section>` : ""}
        ${renderSources(manifest.sources)}
      </div>
    </main>
    <footer class="wrap">
      <p>System ID: <code>${esc(manifest.systemRef)}</code> · Document ID: <code>${esc(manifest.documentId)}</code></p>
    </footer>
  </body>
</html>
`;
}

function renderIndexPage(index, homeHtml, currentSources, hasCustomCss) {
  const latestEntry = index.versions.find((v) => v.version === index.latest) ?? index.versions[0];
  const openHref = buildOpenLink(index.spaUrl, index.siteUrl);
  const installSnippets = [];
  if (index.siteUrl) installSnippets.push(index.siteUrl);
  if (index.module && latestEntry) installSnippets.push(`${index.module}@${latestEntry.version}`);
  const rows = index.versions
    .map((v) => {
      const badge = v.version === index.latest ? ' <span class="badge">Latest</span>' : "";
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
  const releaseAside = latestEntry
    ? `<aside class="card release-card">
        <p class="kicker">Latest release<i></i></p>
        <p class="release-version">${esc(latestEntry.version)}</p>
        ${latestEntry.publishedAt ? `<p class="meta">Published ${esc(latestEntry.publishedAt.slice(0, 10))}</p>` : ""}
        <div class="actions">
          ${
            openHref
              ? `<a class="btn primary" href="${esc(openHref)}">Open in Rolemodel</a><a class="btn" href="${esc(safeHref(latestEntry.json))}">${icon("save", 16)}Download JSON</a>`
              : `<a class="btn primary" href="${esc(safeHref(latestEntry.json))}">${icon("save", 16)}Download JSON</a>`
          }
          <a class="btn" href="${esc(safeHref(latestEntry.yaml))}">Download YAML</a>
          <a class="btn" href="${esc(safeHref(latestEntry.page))}">Release page</a>
        </div>
        ${
          installSnippets.length
            ? `<p class="meta">Paste into Rolemodel SPA or <code>rolemodel.yaml</code>:</p><pre>${esc(installSnippets.join("\n"))}</pre>`
            : ""
        }
      </aside>`
    : "";
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>${esc(index.title)}</title>
    <link rel="stylesheet" href="style.css" />
    ${hasCustomCss ? '<link rel="stylesheet" href="custom.css" />' : ""}
  </head>
  <body>
    <header class="hero">
      <div class="wrap">
        <div class="hero-top">
          ${icon("logo", 30)}
          <p class="eyebrow">Rolemodel rules pack</p>
        </div>
        <div class="hero-title">
          <h1>${esc(index.title)}</h1>
          ${latestEntry ? `<span class="version-pill">${esc(latestEntry.version)}</span>` : ""}
        </div>
        ${index.summary ? `<p class="lead">${esc(index.summary)}</p>` : ""}
      </div>
    </header>
    <main class="wrap">
      <div class="grid">
        <div class="stack">
          ${homeHtml ? `<section class="card">${homeHtml}</section>` : ""}
          <section class="card">
            <p class="kicker">Releases<i></i></p>
            <h2>Version archive</h2>
            <div class="table-wrap">
              <table>
                <thead><tr><th>Version</th><th>Published</th><th>Commit</th><th>Files</th></tr></thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
          </section>
          ${renderSources(currentSources)}
        </div>
        ${releaseAside}
      </div>
    </main>
    <footer class="wrap">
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

  const mappedDoc = mapDocument(doc, true);
  const jsonText = stringifyRolemodel(mappedDoc, "json", { validate: false, mapped: true });
  const yamlText = stringifyRolemodel(mappedDoc, "yaml", { validate: false, mapped: true });
  const integrity = {
    json: sha256(jsonText),
    yaml: sha256(yamlText),
  };

  const targetDir = isAbsolute(options.target) ? options.target : resolve(cwd, options.target);
  const localesDir = join(targetDir, "locales");
  const localeTags = listLocaleTags(localesDir);
  const localizedArtifacts = [];
  const languages = {};
  for (const tag of localeTags) {
    const localized = applyLocaleOverlay(structuredClone(doc), localesDir, { locale: tag });
    validate(localized);
    const mappedLoc = mapDocument(localized, true);
    const lJson = stringifyRolemodel(mappedLoc, "json", { validate: false, mapped: true });
    const lYaml = stringifyRolemodel(mappedLoc, "yaml", { validate: false, mapped: true });
    const jsonName = `ruleset.${tag}.rolemodel.json`;
    const yamlName = `ruleset.${tag}.rolemodel.yaml`;
    localizedArtifacts.push({ jsonName, yamlName, lJson, lYaml });
    languages[tag] = {
      json: `${version}/${jsonName}`,
      yaml: `${version}/${yamlName}`,
      integrity: {
        json: sha256(lJson),
        yaml: sha256(lYaml),
      },
    };
  }
  if (doc.document.language && !languages[doc.document.language]) {
    languages[doc.document.language] = {
      json: `${version}/ruleset.rolemodel.json`,
      yaml: `${version}/ruleset.rolemodel.yaml`,
      integrity,
    };
  }
  const hasLanguages = Object.keys(languages).length > 0;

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

  const accent = options.accent ?? siteCfg.accent ?? DEFAULT_ACCENT;
  if (typeof accent !== "string" || !HEX_COLOR_RE.test(accent.trim())) {
    throw new Error(`accent must be a hex color like ${DEFAULT_ACCENT} (got "${accent}").`);
  }

  const cssPath = options.css
    ? isAbsolute(options.css)
      ? options.css
      : resolve(cwd, options.css)
    : siteCfg.css && pkgManifest?.pkgDir
      ? resolve(pkgManifest.pkgDir, siteCfg.css)
      : undefined;
  let customCss;
  if (cssPath) {
    if (!existsSync(cssPath)) throw new Error(`Custom CSS file not found: ${cssPath}`);
    customCss = await readFile(cssPath, "utf8");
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
    (await detectCommit(
      pkgManifest?.pkgDir ?? (existsSync(resolve(cwd, options.target)) ? resolve(cwd, options.target) : cwd),
    ));
  const publishedAt = options.publishedAt ?? new Date().toISOString();

  const manifest = {
    schemaVersion: 1,
    version,
    publishedAt,
    ...(commit && { commit }),
    ...(pkgManifest?.modulePath && { module: pkgManifest.modulePath }),
    systemRef: doc.document.systemRef,
    documentId: doc.document.id,
    ...(doc.document.language && { language: doc.document.language }),
    rolemodelVersion: doc.rolemodelVersion,
    json: "ruleset.rolemodel.json",
    yaml: "ruleset.rolemodel.yaml",
    integrity,
    ...(hasLanguages && { languages }),
    ...(notesMarkdown && { notes: notesMarkdown }),
    sources,
  };

  const entry = {
    version,
    publishedAt,
    ...(commit && { commit }),
    ...(doc.document.language && { language: doc.document.language }),
    json: `${version}/ruleset.rolemodel.json`,
    yaml: `${version}/ruleset.rolemodel.yaml`,
    manifest: `${version}/manifest.json`,
    page: `${version}/index.html`,
    integrity,
    ...(hasLanguages && { languages }),
    sources,
  };

  const markLatest = options.markLatest !== false;
  const remaining = existingVersions.filter((v) => v.version !== version);
  const versions = markLatest ? [entry, ...remaining] : [...remaining, entry];
  const latest = markLatest
    ? version
    : existingIndex?.latest && remaining.some((v) => v.version === existingIndex.latest)
      ? existingIndex.latest
      : version;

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
  for (const artifact of localizedArtifacts) {
    await writeFile(join(versionDir, artifact.jsonName), artifact.lJson, "utf8");
    await writeFile(join(versionDir, artifact.yamlName), artifact.lYaml, "utf8");
  }
  await writeFile(join(versionDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  await writeFile(
    join(versionDir, "index.html"),
    renderVersionPage(index, entry, manifest, notesMarkdown ? renderSiteMarkdown(notesMarkdown) : "", Boolean(customCss)),
    "utf8",
  );

  await writeFile(join(outDir, "style.css"), buildSiteCss(accent.trim()), "utf8");
  if (customCss !== undefined) {
    await writeFile(join(outDir, "custom.css"), customCss, "utf8");
  }
  await writeFile(join(outDir, "index.json"), JSON.stringify(index, null, 2) + "\n", "utf8");
  await writeFile(
    join(outDir, "index.html"),
    renderIndexPage(index, homeMarkdown ? renderSiteMarkdown(homeMarkdown) : "", sources, Boolean(customCss)),
    "utf8",
  );

  return { outDir, version, index, manifest };
}
