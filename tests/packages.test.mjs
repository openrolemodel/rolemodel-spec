import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { compilePackage, hashPath, parseImportSpecifier } from "../src/packages.mjs";
import { flattenDefinitions } from "../src/semantic.mjs";
import { parseRolemodel } from "../src/documents.mjs";

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), "rolemodel-pkg-test-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

function writeFile(root, rel, content) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
  return full;
}

function git(cwd, ...args) {
  return execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "init.defaultBranch=main", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

function initGitRemote(temp, repoName, files, tag = "v1.0.0", { annotated = false } = {}) {
  const workDir = join(temp, `work-${repoName}`);
  const bareDir = join(temp, `remote-${repoName}.git`);
  mkdirSync(workDir, { recursive: true });
  git(workDir, "init");
  for (const [rel, content] of Object.entries(files)) writeFile(workDir, rel, content);
  git(workDir, "add", ".");
  git(workDir, "commit", "-m", `Initial ${tag}`);
  const commit = git(workDir, "rev-parse", "HEAD");
  if (tag) {
    if (annotated) git(workDir, "tag", "-a", tag, "-m", `Release ${tag}`);
    else git(workDir, "tag", tag);
  }
  git(temp, "clone", "--bare", workDir, bareDir);
  return { workDir, bareDir, commit, url: pathToFileURL(bareDir).href };
}

function updateGitRemote(remote, files, { tag, annotated = false, force = false } = {}) {
  for (const [rel, content] of Object.entries(files)) writeFile(remote.workDir, rel, content);
  git(remote.workDir, "add", ".");
  git(remote.workDir, "commit", "-m", `Update ${tag ?? "commit"}`);
  const commit = git(remote.workDir, "rev-parse", "HEAD");
  if (tag) {
    const args = ["tag"];
    if (force) args.push("-f");
    if (annotated) args.push("-a", tag, "-m", `Release ${tag}`);
    else args.push(tag);
    git(remote.workDir, ...args);
  }
  git(remote.workDir, "push", remote.bareDir, "main", ...(tag ? [force ? `+refs/tags/${tag}` : `refs/tags/${tag}`] : []));
  return commit;
}

const baseManifest = (extra = "") => `module: github.com/test/core
rolemodelVersion: "0.2.0"
document:
  id: test.core.ruleset
  kind: ruleset
  systemRef: test.system
sources:
  test.source.core:
    title: Test Core
    author: Test Author
    version: "1.0.0"
    license:
      id: CC-BY-4.0
      attribution: Test Core
using:
  test.stat: [str: Strength]
sourceRef: test.source.core
${extra}`;

test("parseImportSpecifier accepts Go-style pinned paths and local paths, rejects invalid specs", () => {
  assert.deepEqual(parseImportSpecifier("./local/pack"), { kind: "local", spec: "./local/pack" });
  assert.deepEqual(parseImportSpecifier("../sibling"), { kind: "local", spec: "../sibling" });
  assert.deepEqual(parseImportSpecifier("/abs/pack.yaml"), { kind: "local", spec: "/abs/pack.yaml" });

  assert.deepEqual(parseImportSpecifier("GitHub.com/Alice/Pack/sub@v1.2.3"), {
    kind: "remote",
    spec: "github.com/Alice/Pack/sub@v1.2.3",
    modulePath: "github.com/Alice/Pack/sub",
    repoPath: "github.com/Alice/Pack",
    host: "github.com",
    owner: "Alice",
    repo: "Pack",
    subpath: "sub",
    ref: "v1.2.3",
  });

  assert.throws(() => parseImportSpecifier("github.com/alice/pack"), /must pin an explicit tag or commit SHA/);
  assert.throws(() => parseImportSpecifier("github.com/alice/pack@"), /must pin an explicit tag or commit SHA/);
  assert.throws(() => parseImportSpecifier("github.com/alice/pack@a@b"), /single "@<ref>"/);
  assert.throws(() => parseImportSpecifier("https://github.com/alice/pack.git#v1.0.0"), /instead of a URL/);
  assert.throws(() => parseImportSpecifier("github.com/alice/pack.git@v1.0.0"), /Omit the "\.git"/);
  assert.throws(() => parseImportSpecifier("github.com/alice/pack@HEAD"), /moving ref/);
  assert.throws(() => parseImportSpecifier("github.com/alice/pack@--upload-pack=x"), /cannot start with "-"/);
  assert.throws(() => parseImportSpecifier("github.com/alice/pack/../escape@v1.0.0"), /Invalid path segment/);
  assert.throws(() => parseImportSpecifier("github.com/alice@v1.0.0"), /host\/owner\/repo/);
});

test("pure-YAML package compiles globs with cross-file forward references", async () => {
  await withTemp(async (temp) => {
    const pkg = join(temp, "core");
    writeFile(pkg, "rolemodel.yaml", baseManifest(`files:\n  - "rules/*.yaml"\n`));
    writeFile(
      pkg,
      "rules/01-system.yaml",
      `system test.system:
  name: Test System
  grants: [Strength]
`,
    );
    writeFile(
      pkg,
      "rules/02-stats.yaml",
      `value test.stat.str:
  name: Strength
  valueType: integer
  default: 10
`,
    );
    const doc = await compilePackage(pkg);
    assert.equal(doc.document.id, "test.core.ruleset");
    assert.equal(doc.document.systemRef, "test.system");
    assert.ok(doc.rules.definitions["test.system"]);
    assert.ok(doc.rules.definitions["test.stat.str"]);
  });
});

test("homebrew package imports local system, rule module, and prebuilt base; rejects conflicts", async () => {
  await withTemp(async (temp) => {
    const core = join(temp, "core");
    writeFile(core, "rolemodel.yaml", baseManifest(`files:\n  - rules/core.yaml\n`));
    writeFile(
      core,
      "rules/core.yaml",
      `system test.system:
  name: Test System
  grants: [Strength]
value test.stat.str:
  name: Strength
  valueType: integer
  default: 10
`,
    );

    const prebuilt = join(temp, "prebuilt.rolemodel.json");
    const coreDoc = await compilePackage(core);
    writeFileSync(prebuilt, JSON.stringify(coreDoc, null, 2));

    const brew = join(temp, "brew");
    writeFile(
      brew,
      "rolemodel.yaml",
      `module: github.com/test/brew
rolemodelVersion: "0.2.0"
base: base.rolemodel.json
imports:
  - ./extra.yaml
sources:
  test.source.brew:
    title: Test Brew
    author: Test
    version: "1.0.0"
    license:
      id: CC-BY-4.0
      attribution: Test Brew
sourceRef: test.source.brew
files:
  - rules/hero.yaml
`,
    );
    writeFile(brew, "base.rolemodel.json", JSON.stringify(coreDoc, null, 2));
    writeFile(
      brew,
      "extra.yaml",
      `value test.stat.dex:
  name: Dexterity
  valueType: integer
  default: 12
`,
    );
    writeFile(
      brew,
      "rules/hero.yaml",
      `type test.type.rogue:
  name: Rogue
  grants: [test.stat.dex]
`,
    );
    const brewDoc = await compilePackage(brew);
    assert.ok(brewDoc.rules.definitions["test.stat.dex"]);
    assert.ok(brewDoc.rules.definitions["test.type.rogue"]);
    assert.ok(brewDoc.rules.sources["test.source.brew"]);

    // Reject path traversal in base/files
    const badBase = join(temp, "bad-base");
    writeFile(badBase, "rolemodel.yaml", `rolemodelVersion: "0.2.0"\nbase: ../prebuilt.rolemodel.json\n`);
    await assert.rejects(() => compilePackage(badBase), /escape/);

    const badFiles = join(temp, "bad-files");
    writeFile(badFiles, "rolemodel.yaml", baseManifest(`files:\n  - "../outside.yaml"\n`));
    await assert.rejects(() => compilePackage(badFiles), /escape/);

    // Reject conflicting alias, conflicting definition revision, and incompatible systemRef
    const otherSys = join(temp, "other-sys");
    writeFile(
      otherSys,
      "rolemodel.yaml",
      `rolemodelVersion: "0.2.0"
document:
  id: other.core.ruleset
  kind: ruleset
  systemRef: other.system
sources:
  other.source:
    title: Other
    author: Other
    version: "1.0"
    license: { id: CC0-1.0, attribution: Other }
sourceRef: other.source
files: [sys.yaml]
`,
    );
    writeFile(otherSys, "sys.yaml", `system other.system: { name: Other }\n`);
    const badSys = join(temp, "bad-sys");
    writeFile(badSys, "rolemodel.yaml", `rolemodelVersion: "0.2.0"\nimports:\n  - ../core\n  - ../other-sys\n`);
    await assert.rejects(() => compilePackage(badSys), /Incompatible ruleset/);

    const badAlias = join(temp, "bad-alias");
    writeFile(
      badAlias,
      "rolemodel.yaml",
      `rolemodelVersion: "0.2.0"\nimports:\n  - ../core\naliases:\n  Strength: test.stat.other\n`,
    );
    await assert.rejects(() => compilePackage(badAlias), /Conflicting alias Strength/);

    const dupDef = join(temp, "dup-def");
    writeFile(
      dupDef,
      "rolemodel.yaml",
      `rolemodelVersion: "0.2.0"
document:
  id: dup.core.ruleset
  kind: ruleset
  systemRef: test.system
sources:
  test.source.core:
    title: Test Core
    author: Test Author
    version: "1.0.0"
    license:
      id: CC-BY-4.0
      attribution: Test Core
sourceRef: test.source.core
files: [dup.yaml]
`,
    );
    writeFile(
      dupDef,
      "dup.yaml",
      `system test.system:
  name: Test System
  grants: [test.stat.str]
value test.stat.str:
  name: Different Strength
  valueType: integer
  default: 99
`,
    );
    const badDef = join(temp, "bad-def");
    writeFile(badDef, "rolemodel.yaml", `rolemodelVersion: "0.2.0"\nimports:\n  - ../core\n  - ../dup-def\n`);
    await assert.rejects(() => compilePackage(badDef), /Conflicting revisions of test\.stat\.str/);
  });
});

test("git remote fetch supports lightweight tags, annotated tags, full/short SHAs, subpaths, cache, offline, and rejects branches", async () => {
  await withTemp(async (temp) => {
    const cacheDir = join(temp, "cache");
    const coreRemote = initGitRemote(
      temp,
      "core",
      {
        "rolemodel.yaml": baseManifest(`files:\n  - rules/core.yaml\n`),
        "rules/core.yaml": `system test.system:
  name: Test System
  grants: [Strength]
value test.stat.str:
  name: Strength
  valueType: integer
  default: 10
`,
      },
      "v1.0.0",
    );
    const v11Commit = updateGitRemote(
      coreRemote,
      {
        "rules/core.yaml": `system test.system:
  name: Test System
  grants: [Strength, test.stat.vit]
value test.stat.str:
  name: Strength
  valueType: integer
  default: 10
value test.stat.vit:
  name: Vitality
  valueType: integer
  default: 8
`,
      },
      { tag: "v1.1.0", annotated: true },
    );

    const packsRemote = initGitRemote(
      temp,
      "packs",
      {
        "gear/rolemodel.yaml": `module: github.com/test/packs/gear
rolemodelVersion: "0.2.0"
imports:
  - github.com/test/core@v1.0.0
sources:
  test.source.gear:
    title: Test Gear
    author: Test
    version: "1.0.0"
    license: { id: CC-BY-4.0, attribution: Test Gear }
sourceRef: test.source.gear
files: [gear.yaml]
`,
        "gear/gear.yaml": `type test.gear.pack:
  name: Explorer Pack
`,
      },
      "v1.0.0",
    );

    const remoteMap = {
      "github.com/test/core": coreRemote.url,
      "github.com/test/packs": packsRemote.url,
    };
    const remoteUrl = (p) => remoteMap[p.repoPath];

    // Lightweight tag
    const doc1 = await compilePackage("github.com/test/core@v1.0.0", { cacheDir, remoteUrl });
    assert.ok(doc1.rules.definitions["test.stat.str"]);
    assert.equal(doc1.rules.definitions["test.stat.vit"], undefined);

    // Offline succeeds once cached
    const doc1Offline = await compilePackage("github.com/test/core@v1.0.0", {
      cacheDir,
      remoteUrl,
      offline: true,
    });
    assert.ok(doc1Offline.rules.definitions["test.stat.str"]);

    // Annotated tag
    const doc11 = await compilePackage("github.com/test/core@v1.1.0", { cacheDir, remoteUrl });
    assert.ok(doc11.rules.definitions["test.stat.vit"]);

    // Full SHA & short SHA
    const docSha = await compilePackage(`github.com/test/core@${v11Commit}`, { cacheDir, remoteUrl });
    assert.ok(docSha.rules.definitions["test.stat.vit"]);
    const docShortSha = await compilePackage(`github.com/test/core@${v11Commit.slice(0, 8)}`, {
      cacheDir,
      remoteUrl,
    });
    assert.ok(docShortSha.rules.definitions["test.stat.vit"]);

    // Offline fails on uncached ref
    await assert.rejects(
      () => compilePackage("github.com/test/packs/gear@v1.0.0", { cacheDir, remoteUrl, offline: true }),
      /Offline mode/,
    );

    // Subpath import inside monorepo
    const consumer = join(temp, "consumer");
    writeFile(
      consumer,
      "rolemodel.yaml",
      `rolemodelVersion: "0.2.0"
imports:
  - github.com/test/core@v1.0.0
  - github.com/test/packs/gear@v1.0.0
`,
    );
    const merged = await compilePackage(consumer, { cacheDir, remoteUrl });
    assert.ok(merged.rules.definitions["test.stat.str"]);
    assert.ok(merged.rules.definitions["test.gear.pack"]);

    // Branch ref rejected
    await assert.rejects(
      () => compilePackage("github.com/test/core@main", { cacheDir, remoteUrl }),
      /refers to branch "main"/,
    );
  });
});

test("lockfile creates deterministic pins, detects moved tags, cache tampering, and missing entries", async () => {
  await withTemp(async (temp) => {
    const cacheDir = join(temp, "cache");
    const coreRemote = initGitRemote(
      temp,
      "core",
      {
        "rolemodel.yaml": baseManifest(`files:\n  - rules/core.yaml\n`),
        "rules/core.yaml": `system test.system: { name: Test System, grants: [Strength] }
value test.stat.str: { name: Strength, valueType: integer, default: 10 }
`,
      },
      "v1.0.0",
    );
    const extraRemote = initGitRemote(
      temp,
      "extra",
      {
        "rolemodel.yaml": `module: github.com/test/extra
rolemodelVersion: "0.2.0"
document:
  id: test.extra.ruleset
  kind: ruleset
  systemRef: test.system
sources:
  test.source.extra:
    title: Extra
    author: Test
    version: "1.0.0"
    license: { id: CC-BY-4.0, attribution: Extra }
sourceRef: test.source.extra
files: [extra.yaml]
`,
        "extra.yaml": `system test.system: { name: Test System }
value test.stat.wis: { name: Wisdom, valueType: integer, default: 10 }\n`,
      },
      "v1.0.0",
    );
    const remoteUrl = (p) =>
      p.repoPath === "github.com/test/core" ? coreRemote.url : extraRemote.url;

    const app = join(temp, "app");
    writeFile(app, "rolemodel.yaml", `rolemodelVersion: "0.2.0"\nimports:\n  - github.com/test/core@v1.0.0\n`);

    await compilePackage(app, { cacheDir, remoteUrl, updateLock: true });
    const lockPath = join(app, "rolemodel.lock.yaml");
    assert.ok(existsSync(lockPath));
    const lockText = readFileSync(lockPath, "utf8");
    assert.match(lockText, /lockVersion: 1/);
    assert.match(lockText, new RegExp(`commit: ${coreRemote.commit}`));
    assert.match(lockText, /integrity: sha256:[0-9a-f]{64}/);

    // Verification succeeds
    await compilePackage(app, { cacheDir, remoteUrl });

    // Tampering with cached file fails with integrity mismatch
    const cachedFile = join(
      cacheDir,
      "modules/github.com/test/core/checkouts",
      coreRemote.commit,
      "rules/core.yaml",
    );
    const original = readFileSync(cachedFile, "utf8");
    writeFileSync(cachedFile, original + "\n# tampered\n");
    await assert.rejects(() => compilePackage(app, { cacheDir, remoteUrl }), /integrity mismatch/);
    writeFileSync(cachedFile, original);

    // Verify hashPath matches file and dir deterministically
    assert.equal(await hashPath(cachedFile), await hashPath(cachedFile));

    // Adding new remote import without --update-lock fails with missing lock entry
    writeFile(
      app,
      "rolemodel.yaml",
      `rolemodelVersion: "0.2.0"\nimports:\n  - github.com/test/core@v1.0.0\n  - github.com/test/extra@v1.0.0\n`,
    );
    await assert.rejects(
      () => compilePackage(app, { cacheDir, remoteUrl }),
      /Missing lockfile entry/,
    );

    // Restore imports and force-moving tag on remote fails on fresh cache
    writeFile(app, "rolemodel.yaml", `rolemodelVersion: "0.2.0"\nimports:\n  - github.com/test/core@v1.0.0\n`);
    updateGitRemote(
      coreRemote,
      { "rules/core.yaml": original + "\n# moved tag\n" },
      { tag: "v1.0.0", force: true },
    );
    const freshCache = join(temp, "fresh-cache");
    await assert.rejects(
      () => compilePackage(app, { cacheDir: freshCache, remoteUrl }),
      /commit mismatch/,
    );
  });
});

test("replace precedence (CLI > local > manifest), transitive replace ignored, repo prefix replace, and local base override", async () => {
  await withTemp(async (temp) => {
    const mkPack = (name, val, { extra = "" } = {}) => {
      const dir = join(temp, name);
      writeFile(
        dir,
        "rolemodel.yaml",
        baseManifest(`files:\n  - rules/core.yaml\n${extra}`),
      );
      writeFile(
        dir,
        "rules/core.yaml",
        `system test.system: { name: Test System, grants: [Strength] }
value test.stat.str: { name: Strength, valueType: integer, default: ${val} }
`,
      );
      return dir;
    };

    const pManifest = mkPack("p-manifest", 11);
    const pLocal = mkPack("p-local", 22);
    const pCli = mkPack("p-cli", 33);
    const pTransitiveTarget = mkPack("p-trans-target", 99);

    // Subpath monorepo local override
    const localPacks = join(temp, "local-packs");
    writeFile(
      localPacks,
      "gear/rolemodel.yaml",
      `module: github.com/test/packs/gear
rolemodelVersion: "0.2.0"
imports:
  - github.com/test/core@v1.0.0
sources:
  test.source.gear:
    title: Local Gear
    author: Test
    version: "1.0.0"
    license: { id: CC-BY-4.0, attribution: Local Gear }
sourceRef: test.source.gear
files: [gear.yaml]
`,
    );
    writeFile(localPacks, "gear/gear.yaml", `type test.gear.lantern: { name: Brass Lantern }\n`);

    // Transitive dependency with its own replace (must be ignored!)
    const mid = join(temp, "mid");
    writeFile(
      mid,
      "rolemodel.yaml",
      `module: github.com/test/mid
rolemodelVersion: "0.2.0"
imports:
  - github.com/test/core@v1.0.0
replace:
  github.com/test/core: ${JSON.stringify(pTransitiveTarget)}
`,
    );

    const root = join(temp, "root");
    writeFile(
      root,
      "rolemodel.yaml",
      `rolemodelVersion: "0.2.0"
imports:
  - ../mid
  - github.com/test/packs/gear@v1.0.0
replace:
  github.com/test/core: ${JSON.stringify(pManifest)}
  github.com/test/packs: ${JSON.stringify(localPacks)}
`,
    );

    const fromManifest = await compilePackage(root);
    assert.equal(flattenDefinitions(fromManifest.rules.definitions).definitions["test.stat.str"].default, 11);
    assert.ok(fromManifest.rules.definitions["test.gear.lantern"]);

    writeFile(root, "rolemodel.local.yaml", `replace:\n  github.com/test/core: ${JSON.stringify(pLocal)}\n`);
    const fromLocal = await compilePackage(root);
    assert.equal(flattenDefinitions(fromLocal.rules.definitions).definitions["test.stat.str"].default, 22);

    const fromCli = await compilePackage(root, {
      replace: [`github.com/test/core=${pCli}`],
    });
    assert.equal(flattenDefinitions(fromCli.rules.definitions).definitions["test.stat.str"].default, 33);

    // local base override
    const localBasePack = join(temp, "local-base-pack");
    writeFile(localBasePack, "sample.json", JSON.stringify(fromManifest, null, 2));
    writeFile(localBasePack, "full.json", JSON.stringify(fromCli, null, 2));
    writeFile(localBasePack, "rolemodel.yaml", `rolemodelVersion: "0.2.0"\nbase: sample.json\n`);
    writeFile(localBasePack, "rolemodel.local.yaml", `base: full.json\n`);
    const overriddenBase = await compilePackage(localBasePack);
    assert.equal(flattenDefinitions(overriddenBase.rules.definitions).definitions["test.stat.str"].default, 33);
  });
});

test("version conflicts fail clearly unless replaced at root; diamond deps succeed; cycles fail", async () => {
  await withTemp(async (temp) => {
    const cacheDir = join(temp, "cache");
    const modRemote = initGitRemote(
      temp,
      "mod",
      {
        "rolemodel.yaml": baseManifest(`files:\n  - rules/core.yaml\n`),
        "rules/core.yaml": `system test.system: { name: Test System, grants: [Strength] }
value test.stat.str: { name: Strength, valueType: integer, default: 10 }
`,
      },
      "v1.0.0",
    );
    updateGitRemote(
      modRemote,
      {
        "rules/core.yaml": `system test.system: { name: Test System, grants: [Strength] }
value test.stat.str: { name: Strength, valueType: integer, default: 12 }
`,
      },
      { tag: "v2.0.0" },
    );
    const remoteUrl = () => modRemote.url;

    const packA = join(temp, "a");
    const packB = join(temp, "b");
    const packB1 = join(temp, "b1");
    writeFile(packA, "rolemodel.yaml", `rolemodelVersion: "0.2.0"\nimports:\n  - github.com/test/mod@v1.0.0\n`);
    writeFile(packB, "rolemodel.yaml", `rolemodelVersion: "0.2.0"\nimports:\n  - github.com/test/mod@v2.0.0\n`);
    writeFile(packB1, "rolemodel.yaml", `rolemodelVersion: "0.2.0"\nimports:\n  - github.com/test/mod@v1.0.0\n`);

    // Conflict
    const conflictRoot = join(temp, "conflict");
    writeFile(conflictRoot, "rolemodel.yaml", `rolemodelVersion: "0.2.0"\nimports:\n  - ../a\n  - ../b\n`);
    await assert.rejects(
      () => compilePackage(conflictRoot, { cacheDir, remoteUrl }),
      /Version conflict for module "github\.com\/test\/mod".*a\/rolemodel\.yaml.*b\/rolemodel\.yaml/,
    );

    // Resolve with root replace
    writeFile(
      conflictRoot,
      "rolemodel.yaml",
      `rolemodelVersion: "0.2.0"
imports:
  - ../a
  - ../b
replace:
  github.com/test/mod: github.com/test/mod@v2.0.0
`,
    );
    const resolved = await compilePackage(conflictRoot, { cacheDir, remoteUrl });
    assert.equal(flattenDefinitions(resolved.rules.definitions).definitions["test.stat.str"].default, 12);

    // Diamond dependency
    const diamond = join(temp, "diamond");
    writeFile(diamond, "rolemodel.yaml", `rolemodelVersion: "0.2.0"\nimports:\n  - ../a\n  - ../b1\n`);
    const diamondDoc = await compilePackage(diamond, { cacheDir, remoteUrl });
    assert.equal(flattenDefinitions(diamondDoc.rules.definitions).definitions["test.stat.str"].default, 10);

    // Cycle
    const cycA = join(temp, "cyc-a");
    const cycB = join(temp, "cyc-b");
    writeFile(cycA, "rolemodel.yaml", `rolemodelVersion: "0.2.0"\nimports:\n  - ../cyc-b\n`);
    writeFile(cycB, "rolemodel.yaml", `rolemodelVersion: "0.2.0"\nimports:\n  - ../cyc-a\n`);
    await assert.rejects(() => compilePackage(cycA), /Import cycle detected/);
  });
});

test("CLI compiles package directories (--format json|yaml, --replace) and preserves document + module mode", async () => {
  await withTemp(async (temp) => {
    const core = join(temp, "core");
    writeFile(core, "rolemodel.yaml", baseManifest(`files:\n  - rules/core.yaml\n`));
    writeFile(
      core,
      "rules/core.yaml",
      `system test.system: { name: Test System, grants: [Strength] }
value test.stat.str: { name: Strength, valueType: integer, default: 10 }
`,
    );
    const brew = join(temp, "brew");
    writeFile(
      brew,
      "rolemodel.yaml",
      `rolemodelVersion: "0.2.0"\nimports:\n  - github.com/test/core@v1.0.0\n`,
    );

    const jsonOut = execFileSync(
      process.execPath,
      ["scripts/compile.mjs", "--replace", `github.com/test/core=${core}`, brew],
      { encoding: "utf8" },
    );
    const parsedJson = parseRolemodel(jsonOut, "json");
    assert.equal(parsedJson.document.systemRef, "test.system");

    const yamlOut = execFileSync(
      process.execPath,
      ["scripts/compile.mjs", "--format", "yaml", "--replace", `github.com/test/core=${core}`, brew],
      { encoding: "utf8" },
    );
    const parsedYaml = parseRolemodel(yamlOut, "yaml");
    assert.equal(parsedYaml.document.systemRef, "test.system");

    // Backwards-compatible document + module CLI invocation
    const compatOut = execFileSync(
      process.execPath,
      ["scripts/compile.mjs", "examples/valid/spellcaster.rolemodel.json", "examples/yaml/channel.yaml"],
      { encoding: "utf8" },
    );
    assert.ok(parseRolemodel(compatOut, "json").rules.definitions);
  });
});

test("A presentation-only homebrew package can extend an imported sheet without editing its rules", async () => {
  await withTemp(async temp => {
    const core = join(temp,"core");
    writeFile(core, "rolemodel.yaml", baseManifest("files: [core.yaml]"));
    writeFile(core,"core.yaml",`system test.system:
  name: Test
view test.Sheet:
  name: Sheet
  sections:
    - { id: status, name: Status, components: [] }
`);
    const pack = join(temp,"brew");
    writeFile(pack,"rolemodel.yaml",`module: github.com/test/brew
rolemodelVersion: "0.2.0"
imports: [../core]
files: [view.yaml]
`);
    writeFile(pack,"view.yaml",`sourceRef: test.source.core
extension brew.Status:
  extendsRef: test.Sheet
  insert:
    section: status
    component: { id: conditions, type: effects }
`);
    const result = await compilePackage(pack);
    assert.deepEqual(result.rules.definitions,(await compilePackage(core)).rules.definitions);
    const profile = result.rules.extensions["org.openrolemodel.presentation"];
    assert.equal(profile.extensions["brew.Status"].extendsRef,"test.Sheet");
    assert.ok(profile.views["test.Sheet"]);
  });
});
