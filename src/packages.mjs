import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { applyLocaleOverlay } from "./locales.mjs";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { stringify } from "yaml";
import { fileFormat, parseRolemodel } from "./documents.mjs";
import {
  LOCAL_MANIFEST_KEYS,
  LOCAL_MANIFEST_NAME,
  LOCKFILE_NAME,
  MANIFEST_NAME,
  assertAllowedKeys,
  assertMapping,
  compareLex,
  compilePackageGraph,
  globToRegex,
  isCompleteDocument,
  isLocalPath,
  isPlainObject,
  parseImportSpecifier,
  parseModulePath,
  parseYamlFile,
  recordModule,
  validateManifestData,
  validateRelativePackagePattern,
} from "./package-core.mjs";

export { parseImportSpecifier } from "./package-core.mjs";

const execFileAsync = promisify(execFile);
const LOCK_KEYS = new Set(["lockVersion", "packages"]);
const HEX_SHA_RE = /^[0-9a-f]{7,40}$/i;

function isInside(parent, child) {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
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
      normalizedKey = parseModulePath(key, "replace key").modulePath;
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
  return layers
    .map((entries) => {
      const map = new Map();
      for (const entry of entries) map.set(entry.key, entry);
      return map;
    })
    .filter((map) => map.size > 0);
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

async function readManifest(pkgDir, isRoot, isRemote) {
  const manifestPath = join(pkgDir, MANIFEST_NAME);
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing ${MANIFEST_NAME} in ${pkgDir}`);
  }
  const text = await readFile(manifestPath, "utf8");
  const rawData = parseYamlFile(text, manifestPath);
  const manifest = validateManifestData(rawData, manifestPath);

  if (manifest.base !== undefined && !isInside(pkgDir, resolve(pkgDir, manifest.base))) {
    throw new Error(`Base file "${manifest.base}" escapes package directory ${pkgDir}.`);
  }
  const replaceEntries = normalizeReplaceEntries(manifest.rawReplace, pkgDir, `${manifestPath} replace`);

  let localBase;
  let localReplaceEntries = [];
  if (!isRemote) {
    const localPath = join(pkgDir, LOCAL_MANIFEST_NAME);
    if (existsSync(localPath)) {
      const localText = await readFile(localPath, "utf8");
      const localData = assertMapping(parseYamlFile(localText, localPath), localPath);
      assertAllowedKeys(localData, LOCAL_MANIFEST_KEYS, LOCAL_MANIFEST_NAME);
      if (localData.base !== undefined) {
        if (manifest.document !== undefined) {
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
    ...manifest,
    pkgDir,
    base: localBase ?? manifest.base,
    replaceEntries,
    localReplaceEntries,
  };
}

export async function readPackageManifest(target, options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const full = isAbsolute(target) ? target : resolve(cwd, target);
  if (!existsSync(full)) return null;
  const info = await stat(full);
  const pkgDir = info.isDirectory() ? full : basename(full) === MANIFEST_NAME ? dirname(full) : null;
  if (!pkgDir || !existsSync(join(pkgDir, MANIFEST_NAME))) return null;
  return readManifest(pkgDir, true, false);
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
  const sorted = Object.fromEntries([...packagesMap.entries()].sort(([a], [b]) => compareLex(a, b)));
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

function createNodeLoader() {
  return {
    stackKey: (pkgDir) => `pkg:${pkgDir}`,
    displayStackKey: (key) => key.replace(/^pkg:/, ""),
    readManifest: (pkgDir, meta) => readManifest(pkgDir, meta.isRoot, meta.isRemote),
    async resolveImport(rawImport, pkgDir, manifest, ctx, meta) {
      const parsed = parseImportSpecifier(rawImport);
      const { resolved, replaced } = applyReplace(parsed, ctx.replaceLayers);
      let resolvedPath;
      let childMeta;
      if (resolved.kind === "remote") {
        const fetched = await fetchRemote(resolved, ctx);
        const childTargetKey = `remote:${resolved.spec}`;
        recordModule(ctx, resolved.modulePath, childTargetKey, resolved.spec, manifest.manifestPath);
        resolvedPath = fetched.resolvedPath;
        childMeta = {
          isRoot: false,
          isRemote: true,
          targetKey: childTargetKey,
          label: resolved.spec,
          displayFile: resolved.spec,
          requester: manifest.manifestPath,
          allowRuleModule: true,
        };
      } else {
        resolvedPath =
          resolved.localPath ?? (isAbsolute(resolved.spec) ? resolved.spec : resolve(pkgDir, resolved.spec));
        const childTargetKey = `local:${resolvedPath}`;
        if (replaced && parsed.kind === "remote") {
          recordModule(
            ctx,
            parsed.modulePath,
            childTargetKey,
            `${resolvedPath} (replaces ${parsed.spec})`,
            manifest.manifestPath,
          );
        }
        childMeta = {
          isRoot: false,
          isRemote: meta.isRemote && !replaced,
          targetKey: childTargetKey,
          label: resolvedPath,
          displayFile: resolvedPath,
          requester: manifest.manifestPath,
          allowRuleModule: true,
        };
      }
      if (!existsSync(resolvedPath)) throw new Error(`Target not found: ${resolvedPath}`);
      const info = await stat(resolvedPath);
      if (info.isDirectory()) return { kind: "package", pkgRef: resolvedPath, meta: childMeta };
      if (!info.isFile()) throw new Error(`Unsupported target: ${resolvedPath}`);
      if (basename(resolvedPath) === MANIFEST_NAME) {
        return { kind: "package", pkgRef: dirname(resolvedPath), meta: childMeta };
      }
      const displayFile = childMeta.displayFile ?? resolvedPath;
      const text = await readFile(resolvedPath, "utf8");
      const format = fileFormat(resolvedPath);
      if (format === "json") {
        return { kind: "document", doc: parseRolemodel(text, "json", displayFile), label: childMeta.label };
      }
      const raw = parseYamlFile(text, displayFile);
      if (isCompleteDocument(raw)) {
        return { kind: "document", doc: parseRolemodel(text, "yaml", displayFile), label: childMeta.label };
      }
      return { kind: "rule-module", text, file: displayFile, label: childMeta.label };
    },
    async loadBase(pkgDir, manifest) {
      const basePath = resolve(pkgDir, manifest.base);
      const baseText = await readFile(basePath, "utf8");
      return parseRolemodel(baseText, fileFormat(basePath), basePath);
    },
    async loadFiles(pkgDir, manifest) {
      const entries = await expandFilePatterns(pkgDir, manifest.files);
      const out = [];
      for (const entry of entries) {
        out.push({ file: entry.full, text: await readFile(entry.full, "utf8") });
      }
      return out;
    },
  };
}

async function loadSingleTarget(resolvedPath, ctx, meta) {
  if (!existsSync(resolvedPath)) throw new Error(`Target not found: ${resolvedPath}`);
  const info = await stat(resolvedPath);
  const loader = createNodeLoader();
  if (info.isDirectory()) return compilePackageGraph(resolvedPath, loader, ctx, meta);
  if (!info.isFile()) throw new Error(`Unsupported target: ${resolvedPath}`);
  if (basename(resolvedPath) === MANIFEST_NAME) {
    return compilePackageGraph(dirname(resolvedPath), loader, ctx, meta);
  }
  const displayFile = meta.displayFile ?? resolvedPath;
  const text = await readFile(resolvedPath, "utf8");
  const format = fileFormat(resolvedPath);
  if (format === "json") return parseRolemodel(text, "json", displayFile);
  const raw = parseYamlFile(text, displayFile);
  if (isCompleteDocument(raw)) return parseRolemodel(text, "yaml", displayFile);
  throw new Error(
    `YAML file "${displayFile}" is a rule module, not a complete document. Import it from a ${MANIFEST_NAME} package or pass a base document.`,
  );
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
    return loadSingleTarget(fetched.resolvedPath, ctx, {
      isRoot: true,
      isRemote: true,
      targetKey: `remote:${parsedTarget.spec}`,
      label: parsedTarget.spec,
      displayFile: parsedTarget.spec,
      requester: "<root>",
      allowRuleModule: false,
    });
  }

  const localPath = parsedTarget.localPath;
  if (!existsSync(localPath)) throw new Error(`Target not found: ${target}`);
  const info = await stat(localPath);
  let rootPkgDir;
  if (info.isDirectory()) rootPkgDir = localPath;
  else if (info.isFile() && basename(localPath) === MANIFEST_NAME) rootPkgDir = dirname(localPath);

  if (rootPkgDir) {
    const manifest = await readManifest(rootPkgDir, true, false);
    ctx.replaceLayers = loadReplaceLayers([cliReplace, manifest.localReplaceEntries, manifest.replaceEntries]);
    ctx.lockPath = join(rootPkgDir, LOCKFILE_NAME);
    if (!updateLock) ctx.lock = await readLockfile(ctx.lockPath);
    const doc = await compilePackageGraph(rootPkgDir, createNodeLoader(), ctx, {
      isRoot: true,
      isRemote: false,
      targetKey: `local:${rootPkgDir}`,
      label: rootPkgDir,
      displayFile: target,
      requester: "<root>",
    });
    const localesDir = join(rootPkgDir, "locales");
    if (existsSync(localesDir)) {
      applyLocaleOverlay(doc, localesDir, { locale: options.locale });
    } else if (options.locale) {
      doc.document.language = options.locale;
    }
    if (updateLock) await writeLockfile(ctx.lockPath, ctx.nextLockPackages);
    return doc;
  }

  if (updateLock) {
    throw new Error(`--update-lock requires a local ${MANIFEST_NAME} package.`);
  }
  return loadSingleTarget(localPath, ctx, {
    isRoot: true,
    isRemote: false,
    targetKey: `local:${localPath}`,
    label: target,
    displayFile: target,
    requester: "<root>",
    allowRuleModule: false,
  });
}
