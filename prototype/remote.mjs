import { fileFormat, parseRolemodel } from "../src/documents.mjs";
import {
  MANIFEST_NAME,
  compilePackageGraph,
  isCompleteDocument,
  isLocalPath,
  parseImportSpecifier,
  parseYamlFile,
  recordModule,
  validateManifestData,
  validateRelativePackagePattern,
} from "../src/package-core.mjs";

class GlobUnsupportedError extends Error {}

function ensureTrailingSlash(url) {
  return url.endsWith("/") ? url : url + "/";
}

function getMeta(name) {
  if (typeof document === "undefined") return undefined;
  return document.querySelector(`meta[name="${name}"]`)?.content || undefined;
}

function basenamePosix(path) {
  const parts = path.split("/");
  return parts[parts.length - 1] ?? path;
}

function dirnamePosix(path) {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i);
}

function resolveRepoRelative(baseDir, relSpec) {
  const combined = baseDir ? `${baseDir}/${relSpec}` : relSpec;
  const parts = [];
  for (const part of combined.replaceAll("\\", "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) {
        throw new Error(`Relative import "${relSpec}" escapes the repository root.`);
      }
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join("/");
}

function joinRawUrl(rawBase, parsed, relPath) {
  const prefix = parsed.subpath ? `${parsed.subpath}/` : "";
  const fullPath = `${prefix}${relPath}`.split("/").map(encodeURIComponent).join("/");
  return `${rawBase}${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/${encodeURIComponent(parsed.ref)}/${fullPath}`;
}

async function fetchText(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Could not fetch ${url} (HTTP ${response.status}).`);
  }
  return response.text();
}

async function fetchApiRuleset(apiUrl, target) {
  const url = `${apiUrl}${apiUrl.includes("?") ? "&" : "?"}target=${encodeURIComponent(target)}`;
  const response = await fetch(url);
  const text = await response.text();
  if (!response.ok) {
    let message = `Could not compile ${target} (HTTP ${response.status}).`;
    try {
      const data = JSON.parse(text);
      if (data?.error) message = data.error;
    } catch {
      if (text.trim()) message = text.trim();
    }
    throw new Error(message);
  }
  const doc = parseRolemodel(text, "json", target);
  if (doc.document.kind !== "ruleset") {
    throw new Error(`Expected a Rolemodel ruleset from ${target}.`);
  }
  return doc;
}

export async function sha256Text(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return (
    "sha256:" +
    Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
  );
}

function isRuleAssetPath(path) {
  const lower = path.toLowerCase();
  return (
    (lower.endsWith(".json") || lower.endsWith(".yaml") || lower.endsWith(".yml")) &&
    basenamePosix(lower) !== MANIFEST_NAME
  );
}

function createGitHubLoader(rawBase) {
  return {
    stackKey: (pkg) => `gh:${pkg.spec}`,
    displayStackKey: (key) => key.replace(/^gh:/, ""),
    async readManifest(pkg) {
      const url = joinRawUrl(rawBase, pkg, MANIFEST_NAME);
      const text = await fetchText(url);
      return validateManifestData(parseYamlFile(text, url), url);
    },
    async resolveImport(rawImport, parentPkg, manifest, ctx) {
      const parsed = parseImportSpecifier(rawImport);
      if (parsed.kind === "local") {
        const repoPath = resolveRepoRelative(parentPkg.subpath, parsed.spec);
        if (isRuleAssetPath(repoPath)) {
          const url = joinRawUrl(rawBase, { ...parentPkg, subpath: "" }, repoPath);
          const text = await fetchText(url);
          if (fileFormat(repoPath) === "json") {
            return { kind: "document", doc: parseRolemodel(text, "json", url), label: url };
          }
          const raw = parseYamlFile(text, url);
          if (isCompleteDocument(raw)) {
            return { kind: "document", doc: parseRolemodel(text, "yaml", url), label: url };
          }
          return { kind: "rule-module", text, file: url, label: url };
        }
        const subpath = basenamePosix(repoPath) === MANIFEST_NAME ? dirnamePosix(repoPath) : repoPath;
        const childSpec = `${parentPkg.repoPath}${subpath ? "/" + subpath : ""}@${parentPkg.ref}`;
        const child = parseImportSpecifier(childSpec);
        return {
          kind: "package",
          pkgRef: child,
          meta: {
            isRoot: false,
            isRemote: true,
            targetKey: `remote:${child.spec}`,
            label: child.spec,
            requester: manifest.manifestPath,
          },
        };
      }

      if (parsed.host !== "github.com") {
        throw new Error(
          `Direct browser imports support github.com only (cannot fetch "${parsed.spec}").`,
        );
      }
      if (isRuleAssetPath(parsed.subpath)) {
        const url = joinRawUrl(rawBase, { ...parsed, subpath: "" }, parsed.subpath);
        const text = await fetchText(url);
        if (fileFormat(parsed.subpath) === "json") {
          return { kind: "document", doc: parseRolemodel(text, "json", url), label: parsed.spec };
        }
        const raw = parseYamlFile(text, url);
        if (isCompleteDocument(raw)) {
          return { kind: "document", doc: parseRolemodel(text, "yaml", url), label: parsed.spec };
        }
        return { kind: "rule-module", text, file: url, label: parsed.spec };
      }

      const normalizedSubpath =
        basenamePosix(parsed.subpath) === MANIFEST_NAME ? dirnamePosix(parsed.subpath) : parsed.subpath;
      const targetPkg = parseImportSpecifier(
        `${parsed.repoPath}${normalizedSubpath ? "/" + normalizedSubpath : ""}@${parsed.ref}`,
      );
      recordModule(ctx, targetPkg.modulePath, `remote:${targetPkg.spec}`, targetPkg.spec, manifest.manifestPath);
      return {
        kind: "package",
        pkgRef: targetPkg,
        meta: {
          isRoot: false,
          isRemote: true,
          targetKey: `remote:${targetPkg.spec}`,
          label: targetPkg.spec,
          requester: manifest.manifestPath,
        },
      };
    },
    async loadBase(pkg, manifest) {
      const url = joinRawUrl(rawBase, pkg, manifest.base);
      const text = await fetchText(url);
      return parseRolemodel(text, fileFormat(manifest.base), url);
    },
    async loadFiles(pkg, manifest) {
      const out = [];
      for (const raw of manifest.files) {
        const normalized = validateRelativePackagePattern(raw, "files");
        if (/[*?]/.test(normalized)) {
          throw new GlobUnsupportedError(
            `Glob pattern "${raw}" in files requires a published site or explicit file paths in the browser.`,
          );
        }
        const url = joinRawUrl(rawBase, pkg, normalized);
        out.push({ file: url, text: await fetchText(url) });
      }
      return out;
    },
  };
}

async function fetchGitHubPackage(parsed, rawBase, apiUrl) {
  if (isRuleAssetPath(parsed.subpath)) {
    const url = joinRawUrl(rawBase, { ...parsed, subpath: "" }, parsed.subpath);
    const text = await fetchText(url);
    const doc = parseRolemodel(text, fileFormat(parsed.subpath), url);
    if (doc.document.kind !== "ruleset") {
      throw new Error(`Expected a Rolemodel ruleset at ${parsed.spec}.`);
    }
    return doc;
  }
  const normalizedSubpath =
    basenamePosix(parsed.subpath) === MANIFEST_NAME ? dirnamePosix(parsed.subpath) : parsed.subpath;
  const rootPkg = parseImportSpecifier(
    `${parsed.repoPath}${normalizedSubpath ? "/" + normalizedSubpath : ""}@${parsed.ref}`,
  );
  const ctx = {
    compiledCache: new Map(),
    seenModules: new Map(),
    activeStack: [],
  };
  try {
    return await compilePackageGraph(rootPkg, createGitHubLoader(rawBase), ctx, {
      isRoot: true,
      isRemote: true,
      targetKey: `remote:${rootPkg.spec}`,
      label: rootPkg.spec,
      requester: "<root>",
    });
  } catch (error) {
    if (error instanceof GlobUnsupportedError && apiUrl) {
      return fetchApiRuleset(apiUrl, parsed.spec);
    }
    throw error;
  }
}

export async function installSiteVersion(siteUrl, index, versionName) {
  const base = ensureTrailingSlash(siteUrl);
  const entry = versionName
    ? index.versions.find((v) => v.version === versionName)
    : (index.versions.find((v) => v.version === index.latest) ?? index.versions[0]);
  if (!entry) throw new Error(`Version "${versionName}" was not found in ${base}.`);
  const assetUrl = new URL(entry.json, base).href;
  const text = await fetchText(assetUrl);
  if (entry.integrity?.json && globalThis.crypto?.subtle) {
    const actual = await sha256Text(text);
    if (actual !== entry.integrity.json.toLowerCase()) {
      throw new Error(
        `Integrity mismatch for ${entry.version}: expected ${entry.integrity.json}, got ${actual}.`,
      );
    }
  }
  const doc = parseRolemodel(text, fileFormat(new URL(assetUrl).pathname), assetUrl);
  if (doc.document.kind !== "ruleset") {
    throw new Error(`Expected a Rolemodel ruleset at ${assetUrl}.`);
  }
  return {
    doc,
    meta: {
      origin: "site",
      siteUrl: base,
      version: entry.version,
      ...(entry.integrity?.json && { integrity: entry.integrity.json }),
      label: `Installed · ${entry.version}`,
    },
  };
}

export async function resolveRemoteSource(rawInput, options = {}) {
  const input = String(rawInput ?? "").trim();
  if (!input) throw new Error("Enter a system URL, GitHub package, or local path.");
  const apiUrl = options.apiUrl ?? getMeta("rolemodel-api");
  const rawBase = ensureTrailingSlash(
    options.rawBase ?? getMeta("rolemodel-raw-base") ?? "https://raw.githubusercontent.com/",
  );

  if (isLocalPath(input)) {
    if (!apiUrl) {
      throw new Error("Local paths require running Rolemodel from a local server.");
    }
    const doc = await fetchApiRuleset(apiUrl, input);
    return {
      kind: "ruleset",
      doc,
      meta: { origin: "local", path: input, label: `Local · ${input}` },
    };
  }

  if (/^https?:\/\//i.test(input)) {
    const url = new URL(input);
    const lowerPath = url.pathname.toLowerCase();
    if (
      (lowerPath.endsWith(".json") || lowerPath.endsWith(".yaml") || lowerPath.endsWith(".yml")) &&
      !lowerPath.endsWith("/index.json")
    ) {
      const text = await fetchText(url.href);
      const doc = parseRolemodel(text, fileFormat(url.pathname), url.href);
      if (doc.document.kind !== "ruleset") {
        throw new Error(`Expected a Rolemodel ruleset at ${url.href}.`);
      }
      return {
        kind: "ruleset",
        doc,
        meta: { origin: "url", url: url.href, label: "Installed from URL" },
      };
    }

    const siteUrl = lowerPath.endsWith("/index.json")
      ? ensureTrailingSlash(new URL("./", url.href).href)
      : ensureTrailingSlash(url.href);
    const indexUrl = lowerPath.endsWith("/index.json")
      ? url.href
      : new URL("index.json", siteUrl).href;
    const index = JSON.parse(await fetchText(indexUrl));
    if (
      !index ||
      index.schemaVersion !== 1 ||
      !Array.isArray(index.versions) ||
      !index.versions.length
    ) {
      throw new Error(`Invalid Rolemodel site index at ${indexUrl}.`);
    }
    return { kind: "site", siteUrl, index };
  }

  const parsed = parseImportSpecifier(input);
  if (parsed.host !== "github.com") {
    if (apiUrl) {
      const doc = await fetchApiRuleset(apiUrl, parsed.spec);
      return {
        kind: "ruleset",
        doc,
        meta: { origin: "remote", spec: parsed.spec, version: parsed.ref, label: `Installed · ${parsed.ref}` },
      };
    }
    throw new Error(
      "Direct browser loading supports github.com/<owner>/<repo>@<tag>, published site URLs, or .rolemodel.json/.yaml URLs.",
    );
  }

  const doc = await fetchGitHubPackage(parsed, rawBase, apiUrl);
  return {
    kind: "ruleset",
    doc,
    meta: { origin: "github", spec: parsed.spec, version: parsed.ref, label: `Installed · ${parsed.ref}` },
  };
}

export async function installCatalogEntry(entry, options = {}) {
  let siteError;
  if (entry.siteUrl) {
    try {
      const res = await resolveRemoteSource(entry.siteUrl, options);
      if (res.kind === "site") {
        const version =
          entry.version && res.index.versions.some((v) => v.version === entry.version)
            ? entry.version
            : undefined;
        return { kind: "ruleset", ...(await installSiteVersion(res.siteUrl, res.index, version)) };
      }
      return res;
    } catch (error) {
      siteError = error;
    }
  }
  if (entry.spec) return resolveRemoteSource(entry.spec, options);
  throw siteError ?? new Error(`No downloadable location configured for ${entry.name}.`);
}
