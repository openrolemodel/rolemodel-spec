import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { parseDocument, stringify } from "yaml";
import { compileModule } from "./authoring.mjs";
import { withSource } from "./diagnostics.mjs";
import { fileFormat, parseRolemodel } from "./documents.mjs";
import { equal, mergeAliases, validate } from "./library.mjs";
import { flattenDefinitions } from "./semantic.mjs";

const execFileAsync = promisify(execFile);

const SCHEMA_URI = "urn:rolemodel:schema:character:0.2.0";
const ROLEMODEL_VERSION = "0.2.0";
const MANIFEST_NAME = "rolemodel.yaml";
const LOCAL_MANIFEST_NAME = "rolemodel.local.yaml";
const LOCKFILE_NAME = "rolemodel.lock.yaml";

const MANIFEST_KEYS = new Set([
  "module",
  "rolemodelVersion",
  "base",
  "document",
  "character",
  "sources",
  "pins",
  "aliases",
  "sourceRef",
  "activation",
  "imports",
  "files",
  "replace",
]);
const LOCAL_MANIFEST_KEYS = new Set(["replace", "base"]);
const LOCK_KEYS = new Set(["lockVersion", "packages"]);

const HOST_RE = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const HEX_SHA_RE = /^[0-9a-f]{7,40}$/i;
const DOC_HEADER_RE = /^(character|instance|template|ruleset)\s+\S+$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertMapping(value, label) {
  if (!isPlainObject(value)) throw new Error(`Expected a mapping for ${label}`);
  return value;
}

function assertAllowedKeys(obj, allowed, label) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw new Error(`Unknown ${label} field "${key}"`);
  }
}

function isLocalPath(spec) {
  return spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("/");
}

function isInside(parent, child) {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function parseModulePath(value, label = "module path") {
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

function parseYamlFile(text, file) {
  return withSource(text, file, () => {
    const doc = parseDocument(text, { stringKeys: true, prettyErrors: false, resolveKnownTags: false });
    const issue = doc.errors[0] ?? doc.warnings[0];
    if (issue) throw issue;
    const data = doc.toJS({ maxAliasCount: 0 });
    return data ?? {};
  });
}

function compareLex(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

async function listFilesRecursive(dir, options = {}) {
  const skipNames = options.skipNames ?? new Set([".git", "node_modules"]);
  const out = [];
  async function walk(current, prefix) {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      if (skipNames.has(entry.name)) continue;
      const full = join(current, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(full, rel);
      } else if (entry.isFile()) {
        out.push({ full, rel });
      }
    }
  }
  await walk(dir, "");
  out.sort((a, b) => compareLex(a.rel, b.rel));
  return out;
}

export async function hashPath(targetPath) {
  const info = await stat(targetPath);
  const hash = createHash("sha256");
  if (info.isFile()) {
    const data = await readFile(targetPath);
    hash.update("file\0");
    hash.update(data);
    return `sha256:${hash.digest("hex")}`;
  }
  if (!info.isDirectory()) throw new Error(`Cannot hash unsupported path: ${targetPath}`);
  const files = await listFilesRecursive(targetPath, {
    skipNames: new Set([".git", LOCAL_MANIFEST_NAME, LOCKFILE_NAME]),
  });
  for (const { full, rel } of files) {
    const data = await readFile(full);
    hash.update(`f\0${rel}\0${data.length}\0`);
    hash.update(data);
  }
  return `sha256:${hash.digest("hex")}`;
}

function globToRegex(pattern) {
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

function validateRelativePackagePattern(pattern, label) {
  if (typeof pattern !== "string" || !pattern.length) {
    throw new Error(`Expected a non-empty relative path in ${label}`);
  }
  if (pattern.startsWith("/") || isAbsolute(pattern)) {
    throw new Error(`Path "${pattern}" in ${label} must be relative to the package directory.`);
  }
  const normalized = pattern.replaceAll("\\", "/");
  const segments = normalized.split("/");
  if (segments.includes("..")) {
    throw new Error(`Path "${pattern}" in ${label} cannot escape the package directory.`);
  }
  return posix.normalize(normalized);
}

async function expandFilePatterns(pkgDir, patterns) {
  const seen = new Set();
  const ordered = [];
  let cachedFiles;
  for (const raw of patterns) {
    const normalized = validateRelativePackagePattern(raw, "files");
    const hasGlob = /[*?]/.test(normalized);
    if (!hasGlob) {
      const full = resolve(pkgDir, normalized);
      if (!isInside(pkgDir, full)) {
        throw new Error(`File "${raw}" escapes package directory ${pkgDir}.`);
      }
      if (!existsSync(full)) {
        throw new Error(`Rule file "${raw}" matched no files in ${pkgDir}.`);
      }
      const info = await stat(full);
      if (!info.isFile()) {
        throw new Error(`Rule file "${raw}" is not a file in ${pkgDir}.`);
      }
      if (!seen.has(normalized)) {
        seen.add(normalized);
        ordered.push({ rel: normalized, full });
      }
      continue;
    }
    if (!cachedFiles) cachedFiles = await listFilesRecursive(pkgDir);
    const re = globToRegex(normalized);
    const matches = cachedFiles.filter((f) => re.test(f.rel));
    if (!matches.length) {
      throw new Error(`Pattern "${raw}" in files matched no files in ${pkgDir}.`);
    }
    for (const match of matches) {
      if (!seen.has(match.rel)) {
        seen.add(match.rel);
        ordered.push(match);
      }
    }
  }
  return ordered;
}

function normalizeReplaceEntries(raw, baseDir, label) {
  const out = [];
  if (raw === undefined) return out;
  const map = assertMapping(raw, label);
  for (const [key, target] of Object.entries(map)) {
    if (typeof target !== "string" || !target.length) {
      throw new Error(`Invalid replace target for "${key}" in ${label}`);
    }
    const at = key.indexOf("@");
    let normalizedKey;
    if (at === -1) {
      normalizedKey = parseModulePath(key, `replace key`).modulePath;
    } else {
      const parsedKey = parseImportSpecifier(key);
      if (parsedKey.kind !== "remote") throw new Error(`Invalid replace key "${key}" in ${label}`);
      normalizedKey = parsedKey.spec;
    }
    if (!isLocalPath(target)) {
      const parsedTarget = parseImportSpecifier(target);
      if (parsedTarget.kind !== "remote") throw new Error(`Invalid replace target "${target}" in ${label}`);
    }
    out.push({ key: normalizedKey, target, baseDir });
  }
  return out;
}

function loadReplaceLayers(layers) {
  return layers.map((entries) => {
    const map = new Map();
    for (const entry of entries) map.set(entry.key, entry);
    return map;
  }).filter((map) => map.size > 0);
}

function findReplaceInLayer(parsed, layer) {
  let match = layer.get(parsed.spec) ?? layer.get(parsed.modulePath);
  let suffix = "";
  if (!match) {
    let bestKey = "";
    for (const [key, entry] of layer.entries()) {
      if (key.includes("@")) continue;
      if (parsed.modulePath.startsWith(key + "/") && key.length > bestKey.length) {
        bestKey = key;
        match = entry;
      }
    }
    if (match) suffix = parsed.modulePath.slice(bestKey.length);
  }
  return match ? { match, suffix } : null;
}

function applyReplace(parsed, replaceLayers) {
  if (parsed.kind !== "remote" || !replaceLayers.length) return { resolved: parsed, replaced: false };
  let hit = null;
  for (const layer of replaceLayers) {
    hit = findReplaceInLayer(parsed, layer);
    if (hit) break;
  }
  if (!hit) return { resolved: parsed, replaced: false };
  const { match, suffix } = hit;
  if (isLocalPath(match.target)) {
    const baseTarget = isAbsolute(match.target) ? match.target : resolve(match.baseDir, match.target);
    const localPath = suffix ? resolve(baseTarget, "." + suffix) : baseTarget;
    return {
      resolved: { kind: "local", spec: localPath, localPath },
      replaced: true,
      replacedFrom: parsed.spec,
    };
  }
  const targetParsed = parseImportSpecifier(match.target);
  const nextPath = suffix ? `${targetParsed.modulePath}${suffix}` : targetParsed.modulePath;
  const nextSpec = `${nextPath}@${targetParsed.ref}`;
  return {
    resolved: parseImportSpecifier(nextSpec),
    replaced: true,
    replacedFrom: parsed.spec,
  };
}

function normalizeSources(rawSources, file) {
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

async function readManifest(pkgDir, isRoot, isRemote) {
  const manifestPath = join(pkgDir, MANIFEST_NAME);
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing ${MANIFEST_NAME} in ${pkgDir}`);
  }
  const text = await readFile(manifestPath, "utf8");
  const data = assertMapping(parseYamlFile(text, manifestPath), manifestPath);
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
  if (data.base !== undefined) {
    const baseRel = validateRelativePackagePattern(data.base, "base");
    if (!isInside(pkgDir, resolve(pkgDir, baseRel))) {
      throw new Error(`Base file "${data.base}" escapes package directory ${pkgDir}.`);
    }
  }
  if (data.imports !== undefined && !Array.isArray(data.imports)) {
    throw new Error(`Expected an array for imports in ${manifestPath}.`);
  }
  if (data.files !== undefined && !Array.isArray(data.files)) {
    throw new Error(`Expected an array for files in ${manifestPath}.`);
  }
  const replaceEntries = normalizeReplaceEntries(data.replace, pkgDir, `${manifestPath} replace`);
  const sources = normalizeSources(data.sources, manifestPath);
  const pins = data.pins !== undefined ? assertMapping(data.pins, `${manifestPath} pins`) : undefined;
  const aliases = data.aliases !== undefined ? assertMapping(data.aliases, `${manifestPath} aliases`) : undefined;

  let localBase;
  let localReplaceEntries = [];
  if (!isRemote) {
    const localPath = join(pkgDir, LOCAL_MANIFEST_NAME);
    if (existsSync(localPath)) {
      const localText = await readFile(localPath, "utf8");
      const localData = assertMapping(parseYamlFile(localText, localPath), localPath);
      assertAllowedKeys(localData, LOCAL_MANIFEST_KEYS, LOCAL_MANIFEST_NAME);
      if (localData.base !== undefined) {
        if (data.document !== undefined) {
          throw new Error(`Cannot override "base" in ${localPath} when ${manifestPath} declares "document".`);
        }
        const baseRel = validateRelativePackagePattern(localData.base, "base");
        if (!isInside(pkgDir, resolve(pkgDir, baseRel))) {
          throw new Error(`Local base file "${localData.base}" escapes package directory ${pkgDir}.`);
        }
        localBase = baseRel;
      }
      if (isRoot) {
        localReplaceEntries = normalizeReplaceEntries(localData.replace, pkgDir, `${localPath} replace`);
      }
    }
  }

  return {
    manifestPath,
    modulePath: moduleInfo?.modulePath,
    rolemodelVersion: data.rolemodelVersion ?? ROLEMODEL_VERSION,
    base: localBase ?? (data.base !== undefined ? validateRelativePackagePattern(data.base, "base") : undefined),
    document: data.document,
    character: data.character,
    sources,
    pins,
    aliases,
    sourceRef: data.sourceRef,
    activation: data.activation,
    imports: data.imports ?? [],
    files: data.files ?? [],
    replaceEntries,
    localReplaceEntries,
  };
}

async function readLockfile(lockPath) {
  if (!existsSync(lockPath)) return null;
  const text = await readFile(lockPath, "utf8");
  const data = assertMapping(parseYamlFile(text, lockPath), lockPath);
  assertAllowedKeys(data, LOCK_KEYS, LOCKFILE_NAME);
  if (data.lockVersion !== 1) {
    throw new Error(`Unsupported lockVersion "${data.lockVersion}" in ${lockPath} (expected 1).`);
  }
  const packages = data.packages !== undefined ? assertMapping(data.packages, `${lockPath} packages`) : {};
  const normalized = {};
  for (const [key, entry] of Object.entries(packages)) {
    const obj = assertMapping(entry, `${lockPath} packages["${key}"]`);
    if (typeof obj.commit !== "string" || !/^[0-9a-f]{40}$/i.test(obj.commit)) {
      throw new Error(`Invalid commit hash for "${key}" in ${lockPath}.`);
    }
    if (typeof obj.integrity !== "string" || !/^sha256:[0-9a-f]{64}$/i.test(obj.integrity)) {
      throw new Error(`Invalid integrity hash for "${key}" in ${lockPath}.`);
    }
    normalized[key] = { commit: obj.commit.toLowerCase(), integrity: obj.integrity.toLowerCase() };
  }
  return { lockVersion: 1, packages: normalized };
}

async function writeLockfile(lockPath, packagesMap) {
  const sorted = Object.fromEntries(
    [...packagesMap.entries()].sort(([a], [b]) => compareLex(a, b)),
  );
  const content = stringify({ lockVersion: 1, packages: sorted }, { lineWidth: 0 });
  await writeFile(lockPath, content, "utf8");
}

async function runGit(args, envExtra = {}) {
  const { stdout } = await execFileAsync("git", args, {
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...envExtra },
    maxBuffer: 20 * 1024 * 1024,
  });
  return stdout.trim();
}

async function extractCheckout(bareDir, checkoutsDir, commitSha) {
  const checkoutDir = join(checkoutsDir, commitSha);
  if (existsSync(checkoutDir)) return checkoutDir;
  await mkdir(checkoutsDir, { recursive: true });
  const tmpDir = await mkdtemp(join(checkoutsDir, ".tmp-"));
  const tmpIndex = join(checkoutsDir, `.index-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  try {
    const env = { GIT_INDEX_FILE: tmpIndex };
    await runGit([`--git-dir=${bareDir}`, `--work-tree=${tmpDir}`, "read-tree", commitSha], env);
    await runGit([`--git-dir=${bareDir}`, `--work-tree=${tmpDir}`, "checkout-index", "-a", "-f", `--prefix=${tmpDir}${sep}`], env);
    try {
      await rename(tmpDir, checkoutDir);
    } catch (error) {
      if (!existsSync(checkoutDir)) throw error;
      await rm(tmpDir, { recursive: true, force: true });
    }
  } catch (error) {
    await rm(tmpDir, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(tmpIndex, { force: true });
  }
  return checkoutDir;
}

async function ensureBareRepo(bareDir) {
  if (!existsSync(bareDir)) {
    await mkdir(dirname(bareDir), { recursive: true });
    await runGit(["init", "--bare", bareDir]);
  }
}

async function fetchRemote(parsed, ctx) {
  const cacheKey = parsed.spec;
  if (ctx.remoteCache.has(cacheKey)) return ctx.remoteCache.get(cacheKey);

  const lockEntry = ctx.lock?.packages[parsed.spec];
  if (ctx.lock && !ctx.updateLock && !lockEntry) {
    throw new Error(
      `Missing lockfile entry for "${parsed.spec}" in ${ctx.lockPath}. Run with --update-lock to update it.`,
    );
  }

  const repoCacheDir = join(ctx.cacheDir, "modules", parsed.host, parsed.owner, parsed.repo);
  const bareDir = join(repoCacheDir, "repo.git");
  const checkoutsDir = join(repoCacheDir, "checkouts");
  const remoteUrl = ctx.remoteUrl
    ? ctx.remoteUrl(parsed)
    : `https://${parsed.host}/${parsed.owner}/${parsed.repo}.git`;

  let commitSha;
  let checkoutDir;

  if (ctx.offline) {
    if (lockEntry?.commit && existsSync(join(checkoutsDir, lockEntry.commit))) {
      commitSha = lockEntry.commit;
      checkoutDir = join(checkoutsDir, commitSha);
    } else if (existsSync(bareDir)) {
      try {
        commitSha = await runGit([`--git-dir=${bareDir}`, "rev-parse", "--verify", `refs/tags/${parsed.ref}^{commit}`]);
      } catch {
        if (HEX_SHA_RE.test(parsed.ref)) {
          try {
            commitSha = await runGit([`--git-dir=${bareDir}`, "rev-parse", "--verify", `${parsed.ref}^{commit}`]);
          } catch {
            // handled below
          }
        }
      }
      if (commitSha) {
        commitSha = commitSha.toLowerCase();
        checkoutDir = await extractCheckout(bareDir, checkoutsDir, commitSha);
      }
    }
    if (!commitSha || !checkoutDir) {
      throw new Error(`Offline mode: "${parsed.spec}" is not present in cache ${ctx.cacheDir}.`);
    }
  } else {
    const lsOut = await runGit([
      "ls-remote",
      "--tags",
      "--heads",
      remoteUrl,
      `refs/tags/${parsed.ref}`,
      `refs/tags/${parsed.ref}^{}`,
      `refs/heads/${parsed.ref}`,
    ]);
    const refs = new Map();
    if (lsOut) {
      for (const line of lsOut.split("\n")) {
        const [sha, name] = line.split("\t");
        if (sha && name) refs.set(name, sha.toLowerCase());
      }
    }
    const peeledTag = refs.get(`refs/tags/${parsed.ref}^{}`);
    const tag = refs.get(`refs/tags/${parsed.ref}`);
    const head = refs.get(`refs/heads/${parsed.ref}`);

    if (tag || peeledTag) {
      const remoteSha = peeledTag ?? tag;
      if (lockEntry && !ctx.updateLock && remoteSha !== lockEntry.commit) {
        throw new Error(
          `Lockfile commit mismatch for "${parsed.spec}" in ${ctx.lockPath}: locked ${lockEntry.commit}, remote tag resolves to ${remoteSha}.`,
        );
      }
      commitSha = remoteSha;
      checkoutDir = join(checkoutsDir, commitSha);
      if (!existsSync(checkoutDir)) {
        await ensureBareRepo(bareDir);
        await runGit([
          `--git-dir=${bareDir}`,
          "fetch",
          "--depth=1",
          remoteUrl,
          `+refs/tags/${parsed.ref}:refs/tags/${parsed.ref}`,
        ]);
        const verified = (
          await runGit([`--git-dir=${bareDir}`, "rev-parse", "--verify", `refs/tags/${parsed.ref}^{commit}`])
        ).toLowerCase();
        if (verified !== commitSha) {
          throw new Error(
            `Fetched commit mismatch for "${parsed.spec}": expected ${commitSha}, got ${verified}.`,
          );
        }
        checkoutDir = await extractCheckout(bareDir, checkoutsDir, commitSha);
      }
    } else if (head) {
      throw new Error(
        `Remote import "${parsed.spec}" refers to branch "${parsed.ref}". Pin an immutable tag or commit SHA instead.`,
      );
    } else if (HEX_SHA_RE.test(parsed.ref)) {
      if (
        lockEntry &&
        !ctx.updateLock &&
        lockEntry.commit.startsWith(parsed.ref.toLowerCase()) &&
        existsSync(join(checkoutsDir, lockEntry.commit))
      ) {
        commitSha = lockEntry.commit;
        checkoutDir = join(checkoutsDir, commitSha);
      } else {
        await ensureBareRepo(bareDir);
        let resolved;
        try {
          await runGit([`--git-dir=${bareDir}`, "fetch", "--depth=1", remoteUrl, parsed.ref]);
          resolved = await runGit([`--git-dir=${bareDir}`, "rev-parse", "--verify", `${parsed.ref}^{commit}`]);
        } catch {
          await runGit([
            `--git-dir=${bareDir}`,
            "fetch",
            remoteUrl,
            "+refs/heads/*:refs/remotes/origin/*",
            "+refs/tags/*:refs/tags/*",
          ]);
          try {
            resolved = await runGit([`--git-dir=${bareDir}`, "rev-parse", "--verify", `${parsed.ref}^{commit}`]);
          } catch {
            throw new Error(
              `Remote import "${parsed.spec}" ref "${parsed.ref}" was not found as a tag or commit SHA.`,
            );
          }
        }
        commitSha = resolved.toLowerCase();
        if (lockEntry && !ctx.updateLock && commitSha !== lockEntry.commit) {
          throw new Error(
            `Lockfile commit mismatch for "${parsed.spec}" in ${ctx.lockPath}: locked ${lockEntry.commit}, resolved ${commitSha}.`,
          );
        }
        checkoutDir = await extractCheckout(bareDir, checkoutsDir, commitSha);
      }
    } else {
      throw new Error(
        `Remote import "${parsed.spec}" ref "${parsed.ref}" was not found as a tag or commit SHA.`,
      );
    }
  }

  const resolvedPath = parsed.subpath ? resolve(checkoutDir, parsed.subpath) : checkoutDir;
  if (!isInside(checkoutDir, resolvedPath) || !existsSync(resolvedPath)) {
    throw new Error(`Subpath "${parsed.subpath}" not found in "${parsed.spec}".`);
  }

  const integrity = await hashPath(resolvedPath);
  if (lockEntry && !ctx.updateLock) {
    if (commitSha !== lockEntry.commit) {
      throw new Error(
        `Lockfile commit mismatch for "${parsed.spec}" in ${ctx.lockPath}: locked ${lockEntry.commit}, got ${commitSha}.`,
      );
    }
    if (integrity !== lockEntry.integrity) {
      throw new Error(
        `Lockfile integrity mismatch for "${parsed.spec}" in ${ctx.lockPath}: locked ${lockEntry.integrity}, got ${integrity}.`,
      );
    }
  }
  if (ctx.updateLock) {
    ctx.nextLockPackages.set(parsed.spec, { commit: commitSha, integrity });
  }

  const result = { resolvedPath, commitSha, integrity };
  ctx.remoteCache.set(cacheKey, result);
  return result;
}

function isCompleteDocument(data) {
  if (!isPlainObject(data)) return false;
  if (Object.hasOwn(data, "rolemodelVersion") || Object.hasOwn(data, "$schema") || Object.hasOwn(data, "document")) {
    return true;
  }
  return Object.keys(data).some((k) => DOC_HEADER_RE.test(k));
}

function recordModule(ctx, moduleKey, targetKey, label, requester) {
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

function mergeRulesetInto(target, supplement, importLabel) {
  if (supplement.document.kind !== "ruleset" || supplement.document.systemRef !== target.document.systemRef) {
    throw new Error(
      `Incompatible ruleset "${importLabel}" (expected kind "ruleset" and systemRef "${target.document.systemRef}").`,
    );
  }
  if (supplement.aliases) target.aliases = mergeAliases(target.aliases, supplement.aliases);
  target.rules.sources ??= {};
  for (const group of ["sources", "pins"]) {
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

function mergeManifestMaps(doc, manifest) {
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

function createSkeleton(manifest) {
  const docHeader = structuredClone(assertMapping(manifest.document, `${manifest.manifestPath} document`));
  if (!docHeader.kind) docHeader.kind = "ruleset";
  const doc = {
    $schema: SCHEMA_URI,
    rolemodelVersion: manifest.rolemodelVersion,
    document: docHeader,
    ...(manifest.character !== undefined && { character: structuredClone(manifest.character) }),
    rules: { sources: {}, definitions: {} },
  };
  return doc;
}

async function loadPackageDir(pkgDir, ctx, meta) {
  const stackKey = `pkg:${pkgDir}`;
  if (ctx.activeStack.includes(stackKey)) {
    const cycle = [...ctx.activeStack.slice(ctx.activeStack.indexOf(stackKey)), stackKey]
      .map((k) => k.replace(/^pkg:/, ""));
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
    const manifest = await readManifest(pkgDir, meta.isRoot, meta.isRemote);
    if (manifest.modulePath) {
      recordModule(ctx, manifest.modulePath, meta.targetKey, meta.label, meta.requester);
    }

    const importedDocs = [];
    const importedRuleModules = [];
    for (const rawImport of manifest.imports) {
      const parsed = parseImportSpecifier(rawImport);
      const { resolved, replaced } = applyReplace(parsed, ctx.replaceLayers);
      let loaded;
      if (resolved.kind === "remote") {
        const fetched = await fetchRemote(resolved, ctx);
        const childTargetKey = `remote:${resolved.spec}`;
        recordModule(ctx, resolved.modulePath, childTargetKey, resolved.spec, manifest.manifestPath);
        loaded = await loadResolvedTarget(fetched.resolvedPath, ctx, {
          isRoot: false,
          isRemote: true,
          targetKey: childTargetKey,
          label: resolved.spec,
          displayFile: resolved.spec,
          requester: manifest.manifestPath,
          allowRuleModule: true,
        });
      } else {
        const localPath =
          resolved.localPath ??
          (isAbsolute(resolved.spec) ? resolved.spec : resolve(pkgDir, resolved.spec));
        const childTargetKey = `local:${localPath}`;
        if (replaced && parsed.kind === "remote") {
          recordModule(ctx, parsed.modulePath, childTargetKey, `${localPath} (replaces ${parsed.spec})`, manifest.manifestPath);
        }
        loaded = await loadResolvedTarget(localPath, ctx, {
          isRoot: false,
          isRemote: meta.isRemote && !replaced,
          targetKey: childTargetKey,
          label: localPath,
          displayFile: localPath,
          requester: manifest.manifestPath,
          allowRuleModule: true,
        });
      }
      if (loaded.kind === "rule-module") importedRuleModules.push(loaded);
      else importedDocs.push({ doc: loaded.doc, label: loaded.label });
    }

    let doc;
    if (manifest.base !== undefined) {
      const basePath = resolve(pkgDir, manifest.base);
      const baseText = await readFile(basePath, "utf8");
      doc = structuredClone(parseRolemodel(baseText, fileFormat(basePath), basePath));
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

    const ruleFiles = await expandFilePatterns(pkgDir, manifest.files);
    for (const entry of ruleFiles) {
      const text = await readFile(entry.full, "utf8");
      doc = compileModule(doc, text, { ...moduleOpts, file: entry.full });
    }

    doc = validate(doc);
    ctx.compiledCache.set(stackKey, { doc, modulePath: manifest.modulePath });
    return doc;
  } finally {
    ctx.activeStack.pop();
  }
}

async function loadResolvedTarget(resolvedPath, ctx, meta) {
  if (!existsSync(resolvedPath)) {
    throw new Error(`Target not found: ${resolvedPath}`);
  }
  const info = await stat(resolvedPath);
  if (info.isDirectory()) {
    const doc = await loadPackageDir(resolvedPath, ctx, meta);
    return { kind: "document", doc, label: meta.label };
  }
  if (!info.isFile()) {
    throw new Error(`Unsupported target: ${resolvedPath}`);
  }
  if (basename(resolvedPath) === MANIFEST_NAME) {
    const doc = await loadPackageDir(dirname(resolvedPath), ctx, meta);
    return { kind: "document", doc, label: meta.label };
  }
  const displayFile = meta.displayFile ?? resolvedPath;
  const text = await readFile(resolvedPath, "utf8");
  const format = fileFormat(resolvedPath);
  if (format === "json") {
    return { kind: "document", doc: parseRolemodel(text, "json", displayFile), label: meta.label };
  }
  const raw = parseYamlFile(text, displayFile);
  if (isCompleteDocument(raw)) {
    return { kind: "document", doc: parseRolemodel(text, "yaml", displayFile), label: meta.label };
  }
  if (!meta.allowRuleModule) {
    throw new Error(
      `YAML file "${displayFile}" is a rule module, not a complete document. Import it from a ${MANIFEST_NAME} package or pass a base document.`,
    );
  }
  return { kind: "rule-module", text, file: displayFile, label: meta.label };
}

function normalizeOptionsReplace(rawReplace, cwd) {
  if (!rawReplace) return [];
  if (Array.isArray(rawReplace)) {
    const out = [];
    for (const item of rawReplace) {
      if (typeof item === "string") {
        const eq = item.indexOf("=");
        if (eq <= 0 || eq === item.length - 1) {
          throw new Error(`Invalid replace "${item}". Expected <module>=<target>.`);
        }
        out.push(...normalizeReplaceEntries({ [item.slice(0, eq)]: item.slice(eq + 1) }, cwd, "--replace"));
      } else if (isPlainObject(item)) {
        out.push(...normalizeReplaceEntries(item, cwd, "options.replace"));
      }
    }
    return out;
  }
  return normalizeReplaceEntries(rawReplace, cwd, "options.replace");
}

export async function compilePackage(target, options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const cacheDir = options.cacheDir ?? process.env.ROLEMODEL_CACHE ?? join(homedir(), ".cache", "rolemodel");
  const offline = Boolean(options.offline);
  const updateLock = Boolean(options.updateLock);
  const cliReplace = normalizeOptionsReplace(options.replace, cwd);

  const ctx = {
    cacheDir,
    offline,
    updateLock,
    remoteUrl: options.remoteUrl,
    replaceLayers: loadReplaceLayers([cliReplace]),
    lockPath: undefined,
    lock: null,
    nextLockPackages: new Map(),
    remoteCache: new Map(),
    compiledCache: new Map(),
    seenModules: new Map(),
    activeStack: [],
  };

  if (typeof target !== "string" || !target.length) {
    throw new Error("Package target must be a non-empty path or module specifier.");
  }

  let parsedTarget;
  const candidatePath = isAbsolute(target) ? target : resolve(cwd, target);
  if (isLocalPath(target) || existsSync(candidatePath)) {
    parsedTarget = { kind: "local", spec: target, localPath: candidatePath };
  } else {
    parsedTarget = parseImportSpecifier(target);
  }

  if (parsedTarget.kind === "remote") {
    if (updateLock) {
      throw new Error(`--update-lock requires a local ${MANIFEST_NAME} package.`);
    }
    const fetched = await fetchRemote(parsedTarget, ctx);
    const loaded = await loadResolvedTarget(fetched.resolvedPath, ctx, {
      isRoot: true,
      isRemote: true,
      targetKey: `remote:${parsedTarget.spec}`,
      label: parsedTarget.spec,
      displayFile: parsedTarget.spec,
      requester: "<root>",
      allowRuleModule: false,
    });
    return loaded.doc;
  }

  const localPath = parsedTarget.localPath;
  if (!existsSync(localPath)) {
    throw new Error(`Target not found: ${target}`);
  }
  const info = await stat(localPath);
  let rootPkgDir;
  if (info.isDirectory()) {
    rootPkgDir = localPath;
  } else if (info.isFile() && basename(localPath) === MANIFEST_NAME) {
    rootPkgDir = dirname(localPath);
  }

  if (rootPkgDir) {
    const manifest = await readManifest(rootPkgDir, true, false);
    ctx.replaceLayers = loadReplaceLayers([cliReplace, manifest.localReplaceEntries, manifest.replaceEntries]);
    ctx.lockPath = join(rootPkgDir, LOCKFILE_NAME);
    if (!updateLock) {
      ctx.lock = await readLockfile(ctx.lockPath);
    }
    const doc = await loadPackageDir(rootPkgDir, ctx, {
      isRoot: true,
      isRemote: false,
      targetKey: `local:${rootPkgDir}`,
      label: rootPkgDir,
      displayFile: target,
      requester: "<root>",
    });
    if (updateLock) {
      await writeLockfile(ctx.lockPath, ctx.nextLockPackages);
    }
    return doc;
  }

  if (updateLock) {
    throw new Error(`--update-lock requires a local ${MANIFEST_NAME} package.`);
  }
  const loaded = await loadResolvedTarget(localPath, ctx, {
    isRoot: true,
    isRemote: false,
    targetKey: `local:${localPath}`,
    label: target,
    displayFile: target,
    requester: "<root>",
    allowRuleModule: false,
  });
  return loaded.doc;
}
