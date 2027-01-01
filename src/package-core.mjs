import { importsOf } from "./namespaces.mjs";
import { parseDocument } from "yaml";
import { compileModule } from "./authoring.mjs";
import { withSource } from "./diagnostics.mjs";
import { presentationKey, validatePresentation } from "./presentation.mjs";
import { equal, mergeAliases, mergePresentation, validate } from "./library.mjs";
import { flattenDefinitions } from "./semantic.mjs";

export const SCHEMA_URI = "urn:rolemodel:schema:character:0.2.0";
export const ROLEMODEL_VERSION = "0.2.0";
export const MANIFEST_NAME = "rolemodel.yaml";
export const LOCAL_MANIFEST_NAME = "rolemodel.local.yaml";
export const LOCKFILE_NAME = "rolemodel.lock.yaml";

export const MANIFEST_KEYS = new Set([
  "module",
  "rolemodelVersion",
  "base",
  "document",
  "character",
  "sources",
  "pins",
  "aliases",
  "using",
  "sourceRef",
  "activation",
  "imports",
  "files",
  "replace",
  "site",
]);
export const LOCAL_MANIFEST_KEYS = new Set(["replace", "base"]);
export const SITE_KEYS = new Set(["title", "summary", "home", "spaUrl", "url", "accent", "css"]);

const HOST_RE = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const DOC_HEADER_RE = /^(character|instance|template|ruleset)\s+\S+$/;

export function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function assertMapping(value, label) {
  if (!isPlainObject(value)) throw new Error(`Expected a mapping for ${label}`);
  return value;
}

export function assertAllowedKeys(obj, allowed, label) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw new Error(`Unknown ${label} field "${key}"`);
  }
}

export function compareLex(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function isLocalPath(spec) {
  return spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("/");
}

export function parseModulePath(value, label = "module path") {
  if (typeof value !== "string" || !value.length) throw new Error(`Expected a non-empty ${label}`);
  if (value.includes("://")) {
    throw new Error(`Invalid ${label} "${value}". Use Go-style host/owner/repo[/subpath] without a URL scheme.`);
  }
  if (value.includes("@")) {
    throw new Error(`Invalid ${label} "${value}". Do not include @<ref> in ${label}.`);
  }
  const parts = value.split("/");
  if (parts.length < 3) {
    throw new Error(`Invalid ${label} "${value}". Expected host/owner/repo[/subpath].`);
  }
  const host = parts[0].toLowerCase();
  if (!HOST_RE.test(host)) {
    throw new Error(`Invalid host "${parts[0]}" in ${label} "${value}".`);
  }
  const owner = parts[1];
  const repo = parts[2];
  const rest = parts.slice(3);
  for (const seg of [owner, repo, ...rest]) {
    if (!seg || seg === "." || seg === ".." || !SEGMENT_RE.test(seg)) {
      throw new Error(`Invalid path segment "${seg}" in ${label} "${value}".`);
    }
  }
  if (repo.endsWith(".git")) {
    throw new Error(`Invalid repository "${repo}" in ${label} "${value}". Omit the ".git" suffix.`);
  }
  const repoPath = `${host}/${owner}/${repo}`;
  const subpath = rest.join("/");
  return {
    modulePath: subpath ? `${repoPath}/${subpath}` : repoPath,
    repoPath,
    host,
    owner,
    repo,
    subpath,
  };
}

function validateRef(ref, spec) {
  if (!ref) {
    throw new Error(`Remote import "${spec}" must pin an explicit tag or commit SHA with @<ref>.`);
  }
  if (ref.startsWith("-")) {
    throw new Error(`Invalid ref "${ref}" in remote import "${spec}". Refs cannot start with "-".`);
  }
  if (/[\s~^:?*[\\]/.test(ref) || ref.includes("..") || ref.includes("@{")) {
    throw new Error(`Invalid ref "${ref}" in remote import "${spec}".`);
  }
  if (ref.toLowerCase() === "head") {
    throw new Error(`Remote import "${spec}" cannot use moving ref "${ref}". Pin a tag or commit SHA instead.`);
  }
}

export function parseImportSpecifier(spec) {
  if (typeof spec !== "string" || !spec.length) {
    throw new Error("Import specifier must be a non-empty string");
  }
  if (isLocalPath(spec)) return { kind: "local", spec };
  if (spec.includes("://")) {
    throw new Error(`Invalid remote import "${spec}". Use Go-style host/owner/repo[/subpath]@<ref> instead of a URL.`);
  }
  const at = spec.indexOf("@");
  if (at === -1) {
    throw new Error(`Remote import "${spec}" must pin an explicit tag or commit SHA with @<ref>.`);
  }
  if (spec.indexOf("@", at + 1) !== -1) {
    throw new Error(`Invalid remote import "${spec}". Expected a single "@<ref>" suffix.`);
  }
  const rawPath = spec.slice(0, at);
  const ref = spec.slice(at + 1);
  validateRef(ref, spec);
  const parsedPath = parseModulePath(rawPath, "remote import");
  return {
    kind: "remote",
    spec: `${parsedPath.modulePath}@${ref}`,
    ...parsedPath,
    ref,
  };
}

export function parseYamlFile(text, file) {
  return withSource(text, file, () => {
    const doc = parseDocument(text, { stringKeys: true, prettyErrors: false, resolveKnownTags: false });
    const issue = doc.errors[0] ?? doc.warnings[0];
    if (issue) throw issue;
    const data = doc.toJS({ maxAliasCount: 0 });
    return data ?? {};
  });
}

function normalizePosix(path) {
  const parts = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/") || ".";
}

export function validateRelativePackagePattern(pattern, label) {
  if (typeof pattern !== "string" || !pattern.length) {
    throw new Error(`Expected a non-empty relative path in ${label}`);
  }
  if (pattern.startsWith("/") || /^[A-Za-z]:[\\/]/.test(pattern)) {
    throw new Error(`Path "${pattern}" in ${label} must be relative to the package directory.`);
  }
  const normalized = pattern.replaceAll("\\", "/");
  const segments = normalized.split("/");
  if (segments.includes("..")) {
    throw new Error(`Path "${pattern}" in ${label} cannot escape the package directory.`);
  }
  return normalizePosix(normalized);
}

export function globToRegex(pattern) {
  let out = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      out += "\\" + ch;
    } else {
      out += ch;
    }
  }
  return new RegExp(out + "$");
}

export function normalizeSources(rawSources, file) {
  if (rawSources === undefined) return {};
  const map = assertMapping(rawSources, `${file} sources`);
  const out = {};
  for (const [id, entry] of Object.entries(map)) {
    const obj = assertMapping(entry, `${file} sources.${id}`);
    if (obj.id !== undefined && obj.id !== id) {
      throw new Error(`Source "${id}" has mismatched id "${obj.id}" in ${file}`);
    }
    out[id] = { id, ...structuredClone(obj) };
  }
  return out;
}

function validateHttpUrl(value, label) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value)) {
    throw new Error(`${label} must be an http:// or https:// URL.`);
  }
  return value;
}

export function validateSiteConfig(rawSite, manifestPath) {
  if (rawSite === undefined) return undefined;
  const site = assertMapping(rawSite, `${manifestPath} site`);
  assertAllowedKeys(site, SITE_KEYS, `${MANIFEST_NAME} site`);
  const out = {};
  if (site.title !== undefined) {
    if (typeof site.title !== "string" || !site.title.trim()) {
      throw new Error(`site.title must be a non-empty string in ${manifestPath}.`);
    }
    out.title = site.title.trim();
  }
  if (site.summary !== undefined) {
    if (typeof site.summary !== "string" || !site.summary.trim()) {
      throw new Error(`site.summary must be a non-empty string in ${manifestPath}.`);
    }
    out.summary = site.summary.trim();
  }
  if (site.home !== undefined) {
    out.home = validateRelativePackagePattern(site.home, "site.home");
  }
  if (site.url !== undefined) {
    out.url = validateHttpUrl(site.url, `${manifestPath} site.url`);
  }
  if (site.spaUrl !== undefined) {
    out.spaUrl = validateHttpUrl(site.spaUrl, `${manifestPath} site.spaUrl`);
  }
  if (site.accent !== undefined) {
    if (typeof site.accent !== "string" || !/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(site.accent.trim())) {
      throw new Error(`site.accent must be a hex color like #1d5146 in ${manifestPath}.`);
    }
    out.accent = site.accent.trim();
  }
  if (site.css !== undefined) {
    out.css = validateRelativePackagePattern(site.css, "site.css");
  }
  return out;
}

export function validateManifestData(data, manifestPath) {
  assertMapping(data, manifestPath);
  assertAllowedKeys(data, MANIFEST_KEYS, MANIFEST_NAME);

  if (data.rolemodelVersion !== undefined && data.rolemodelVersion !== ROLEMODEL_VERSION) {
    throw new Error(
      `Unsupported rolemodelVersion "${data.rolemodelVersion}" in ${manifestPath} (expected "${ROLEMODEL_VERSION}").`,
    );
  }
  const moduleInfo = data.module !== undefined ? parseModulePath(data.module, "module") : undefined;
  if (data.base !== undefined && data.document !== undefined) {
    throw new Error(`Cannot specify both "base" and "document" in ${manifestPath}.`);
  }
  if (data.character !== undefined) {
    if (data.document === undefined) {
      throw new Error(`"character" requires "document" in ${manifestPath}.`);
    }
    if (data.document?.kind === "ruleset") {
      throw new Error(`"character" is not allowed when document.kind is "ruleset" in ${manifestPath}.`);
    }
  }
  const base = data.base !== undefined ? validateRelativePackagePattern(data.base, "base") : undefined;
  if (data.imports !== undefined && !Array.isArray(data.imports)) {
    throw new Error(`Expected an array for imports in ${manifestPath}.`);
  }
  if (data.files !== undefined && !Array.isArray(data.files)) {
    throw new Error(`Expected an array for files in ${manifestPath}.`);
  }
  const sources = normalizeSources(data.sources, manifestPath);
  const pins = data.pins !== undefined ? assertMapping(data.pins, `${manifestPath} pins`) : undefined;
  if (data.using !== undefined && data.aliases !== undefined) throw new Error("Cannot combine using and aliases");
  const aliases = data.using !== undefined ? importsOf(data.using) : data.aliases !== undefined ? assertMapping(data.aliases, `${manifestPath} aliases`) : undefined;
  const site = validateSiteConfig(data.site, manifestPath);

  return {
    manifestPath,
    modulePath: moduleInfo?.modulePath,
    rolemodelVersion: data.rolemodelVersion ?? ROLEMODEL_VERSION,
    base,
    document: data.document,
    character: data.character,
    sources,
    pins,
    aliases,
    sourceRef: data.sourceRef,
    activation: data.activation,
    imports: data.imports ?? [],
    files: data.files ?? [],
    rawReplace: data.replace,
    site,
  };
}

export function isCompleteDocument(data) {
  if (!isPlainObject(data)) return false;
  if (Object.hasOwn(data, "rolemodelVersion") || Object.hasOwn(data, "$schema") || Object.hasOwn(data, "document")) {
    return true;
  }
  return Object.keys(data).some((k) => DOC_HEADER_RE.test(k));
}

export function recordModule(ctx, moduleKey, targetKey, label, requester) {
  if (!moduleKey) return;
  const existing = ctx.seenModules.get(moduleKey);
  if (!existing) {
    ctx.seenModules.set(moduleKey, {
      targetKey,
      label,
      requesters: new Set([requester]),
    });
    return;
  }
  if (existing.targetKey !== targetKey) {
    const prior = [...existing.requesters].join(", ");
    throw new Error(
      `Version conflict for module "${moduleKey}": ${prior} requires ${existing.label}, while ${requester} requires ${label}. Resolve it with "replace" in the root rolemodel.yaml, rolemodel.local.yaml, or --replace.`,
    );
  }
  existing.requesters.add(requester);
}

export function mergeRulesetInto(target, supplement, importLabel) {
  if (supplement.document.kind !== "ruleset" || supplement.document.systemRef !== target.document.systemRef) {
    throw new Error(
      `Incompatible ruleset "${importLabel}" (expected kind "ruleset" and systemRef "${target.document.systemRef}").`,
    );
  }
  if (supplement.aliases) target.aliases = mergeAliases(target.aliases, supplement.aliases);
  mergePresentation(target.rules, supplement.rules.extensions?.[presentationKey]);
  target.rules.sources ??= {};
  for (const group of ["sources", "pins", "publicAliases"]) {
    const srcBucket = supplement.rules[group];
    if (!srcBucket) continue;
    const dstBucket = (target.rules[group] ??= {});
    for (const [id, value] of Object.entries(srcBucket)) {
      if (Object.hasOwn(dstBucket, id) && !equal(dstBucket[id], value)) {
        throw new Error(`Conflicting revisions of ${id}`);
      }
      dstBucket[id] = structuredClone(value);
    }
  }
  const existingFlat = flattenDefinitions(target.rules.definitions).definitions;
  const incomingFlat = flattenDefinitions(supplement.rules.definitions).definitions;
  for (const [id, incomingDef] of Object.entries(incomingFlat)) {
    if (Object.hasOwn(existingFlat, id) && !equal(existingFlat[id], incomingDef)) {
      throw new Error(`Conflicting revisions of ${id}`);
    }
  }
  target.rules.definitions ??= {};
  for (const [id, value] of Object.entries(supplement.rules.definitions ?? {})) {
    if (Object.hasOwn(target.rules.definitions, id)) {
      if (!equal(target.rules.definitions[id], value)) {
        throw new Error(`Conflicting revisions of ${id}`);
      }
      continue;
    }
    if (Object.hasOwn(existingFlat, id)) continue;
    target.rules.definitions[id] = structuredClone(value);
  }
  delete target.resolved;
}

export function mergeManifestMaps(doc, manifest) {
  if (manifest.aliases) doc.aliases = mergeAliases(doc.aliases, manifest.aliases);
  for (const group of ["sources", "pins"]) {
    const src = manifest[group];
    if (!src || !Object.keys(src).length) continue;
    const dst = (doc.rules[group] ??= {});
    for (const [id, value] of Object.entries(src)) {
      if (Object.hasOwn(dst, id) && !equal(dst[id], value)) {
        throw new Error(`Conflicting revisions of ${id}`);
      }
      dst[id] = structuredClone(value);
    }
  }
}

export function createSkeleton(manifest) {
  const docHeader = structuredClone(assertMapping(manifest.document, `${manifest.manifestPath} document`));
  if (!docHeader.kind) docHeader.kind = "ruleset";
  return {
    $schema: SCHEMA_URI,
    rolemodelVersion: manifest.rolemodelVersion,
    document: docHeader,
    ...(manifest.character !== undefined && { character: structuredClone(manifest.character) }),
    rules: { sources: {}, definitions: {} },
  };
}

export async function compilePackageGraph(rootRef, loader, ctx, rootMeta) {
  async function loadPkg(pkgRef, meta) {
    const stackKey = loader.stackKey(pkgRef);
    if (ctx.activeStack.includes(stackKey)) {
      const cycle = [...ctx.activeStack.slice(ctx.activeStack.indexOf(stackKey)), stackKey].map((k) =>
        loader.displayStackKey ? loader.displayStackKey(k) : k,
      );
      throw new Error(`Import cycle detected: ${cycle.join(" -> ")}`);
    }
    if (ctx.compiledCache.has(stackKey)) {
      const cached = ctx.compiledCache.get(stackKey);
      if (cached.modulePath) {
        recordModule(ctx, cached.modulePath, meta.targetKey, meta.label, meta.requester);
      }
      return cached.doc;
    }

    ctx.activeStack.push(stackKey);
    try {
      const manifest = await loader.readManifest(pkgRef, meta);
      if (manifest.modulePath) {
        recordModule(ctx, manifest.modulePath, meta.targetKey, meta.label, meta.requester);
      }

      const importedDocs = [];
      const importedRuleModules = [];
      for (const rawImport of manifest.imports) {
        const edge = await loader.resolveImport(rawImport, pkgRef, manifest, ctx, meta);
        if (edge.kind === "package") {
          const childDoc = await loadPkg(edge.pkgRef, edge.meta);
          importedDocs.push({ doc: childDoc, label: edge.meta.label });
        } else if (edge.kind === "rule-module") {
          importedRuleModules.push(edge);
        } else {
          importedDocs.push({ doc: edge.doc, label: edge.label });
        }
      }

      let doc;
      if (manifest.base !== undefined) {
        doc = structuredClone(await loader.loadBase(pkgRef, manifest));
      } else if (manifest.document !== undefined) {
        doc = createSkeleton(manifest);
      } else if (importedDocs.length) {
        doc = structuredClone(importedDocs.shift().doc);
      } else {
        throw new Error(
          `Package ${manifest.manifestPath} must declare "base", "document", or import a ruleset/document.`,
        );
      }

      for (const imp of importedDocs) {
        mergeRulesetInto(doc, imp.doc, imp.label);
      }
      mergeManifestMaps(doc, manifest);

      const moduleOpts = {
        validate: false,
        ...(manifest.sourceRef !== undefined && { sourceRef: manifest.sourceRef }),
        ...(manifest.activation !== undefined && { activation: manifest.activation }),
      };

      for (const mod of importedRuleModules) {
        doc = compileModule(doc, mod.text, { ...moduleOpts, file: mod.file });
      }

      const ruleFiles = await loader.loadFiles(pkgRef, manifest);
      for (const entry of ruleFiles) {
        doc = compileModule(doc, entry.text, { ...moduleOpts, file: entry.file });
      }

      doc = validatePresentation(validate(doc));
      ctx.compiledCache.set(stackKey, { doc, modulePath: manifest.modulePath });
      return doc;
    } finally {
      ctx.activeStack.pop();
    }
  }

  return loadPkg(rootRef, rootMeta);
}
