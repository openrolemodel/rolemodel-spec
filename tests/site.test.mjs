import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseRolemodel } from "../src/documents.mjs";
import { buildSite } from "../src/site.mjs";

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), "rolemodel-site-test-"));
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

function sha256(text) {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

function makePack(pkg, statDefault = 10) {
  writeFile(
    pkg,
    "rolemodel.yaml",
    `module: github.com/test/site-pack
rolemodelVersion: "0.2.0"
document:
  id: test.site.ruleset
  kind: ruleset
  systemRef: test.system
sources:
  test.source.core:
    title: Test Site Rules
    author: Test Author
    version: "1.0"
    url: https://example.com/rules
    license:
      id: CC-BY-4.0
      attribution: Test Site Rules (CC-BY-4.0)
sourceRef: test.source.core
files: [rules/core.yaml]
site:
  title: Test Pack
  summary: Sample published rules pack.
  home: docs/home.md
  url: https://example.github.io/site-pack/
  spaUrl: https://example.github.io/rolemodel/
`,
  );
  writeFile(
    pkg,
    "docs/home.md",
    `## Welcome\n\nCustom **pack** intro.\n\n<script>alert("xss")</script>\n`,
  );
  writeFile(
    pkg,
    "rules/core.yaml",
    `system test.system:
  name: Test System
  grants: [test.stat.str]
value test.stat.str:
  name: Strength
  valueType: integer
  default: ${statDefault}
`,
  );
}

test("buildSite generates landing page, index.json, version archive, integrity hashes, and escapes HTML", async () => {
  await withTemp(async (temp) => {
    const pkg = join(temp, "pack");
    const outDir = join(temp, "site");
    makePack(pkg, 10);
    const notesFile = writeFile(temp, "notes.md", "- Initial beta release\n- <img src=x onerror=alert(1)>\n");

    const built = await buildSite({
      target: pkg,
      version: "v1.0-beta1",
      outDir,
      notes: notesFile,
      commit: "abcdef0123456789abcdef0123456789abcdef01",
      publishedAt: "2026-12-24T00:00:00.000Z",
    });

    assert.equal(built.index.latest, "v1.0-beta1");
    assert.equal(built.index.versions.length, 1);

    const indexJson = JSON.parse(readFileSync(join(outDir, "index.json"), "utf8"));
    const vDir = join(outDir, "v1.0-beta1");
    const manifest = JSON.parse(readFileSync(join(vDir, "manifest.json"), "utf8"));
    const jsonText = readFileSync(join(vDir, "ruleset.rolemodel.json"), "utf8");
    const yamlText = readFileSync(join(vDir, "ruleset.rolemodel.yaml"), "utf8");
    const indexHtml = readFileSync(join(outDir, "index.html"), "utf8");
    const versionHtml = readFileSync(join(vDir, "index.html"), "utf8");

    assert.equal(indexJson.schemaVersion, 1);
    assert.equal(indexJson.module, "github.com/test/site-pack");
    assert.equal(manifest.integrity.json, sha256(jsonText));
    assert.equal(manifest.integrity.yaml, sha256(yamlText));
    assert.equal(parseRolemodel(jsonText, "json").document.systemRef, "test.system");
    assert.equal(parseRolemodel(yamlText, "yaml").document.systemRef, "test.system");

    assert.match(indexHtml, /<strong>pack<\/strong>/);
    assert.doesNotMatch(indexHtml, /<script>/i);
    assert.match(indexHtml, /&lt;script&gt;/);
    assert.match(indexHtml, /system=https%3A%2F%2Fexample\.github\.io%2Fsite-pack%2F/);
    assert.match(indexHtml, /github\.com\/test\/site-pack@v1\.0-beta1/);

    assert.doesNotMatch(versionHtml, /<img /i);
    assert.match(versionHtml, /&lt;img/);
    assert.match(versionHtml, /abcdef012345/);
  });
});

test("buildSite preserves archived versions across outDir, --archive, and --no-latest", async () => {
  await withTemp(async (temp) => {
    const pkg = join(temp, "pack");
    const out1 = join(temp, "site1");
    const out2 = join(temp, "site2");
    makePack(pkg, 10);

    await buildSite({ target: pkg, version: "v1.0.0", outDir: out1, publishedAt: "2026-12-01T00:00:00.000Z" });
    writeFile(
      pkg,
      "rules/core.yaml",
      `system test.system: { name: Test System, grants: [test.stat.str] }
value test.stat.str: { name: Strength, valueType: integer, default: 12 }
`,
    );
    await buildSite({
      target: pkg,
      version: "v2.0.0",
      outDir: out2,
      archiveDir: out1,
      publishedAt: "2026-12-10T00:00:00.000Z",
    });

    const idx2 = JSON.parse(readFileSync(join(out2, "index.json"), "utf8"));
    assert.equal(idx2.latest, "v2.0.0");
    assert.deepEqual(
      idx2.versions.map((v) => v.version),
      ["v2.0.0", "v1.0.0"],
    );
    assert.ok(existsSync(join(out2, "v1.0.0/ruleset.rolemodel.json")));
    assert.ok(existsSync(join(out2, "v2.0.0/ruleset.rolemodel.json")));

    // Publish patch with --no-latest in place via CLI
    execFileSync(
      process.execPath,
      ["scripts/site.mjs", "--version", "v1.0.1", "--out", out2, "--no-latest", pkg],
      { encoding: "utf8" },
    );
    const idx3 = JSON.parse(readFileSync(join(out2, "index.json"), "utf8"));
    assert.equal(idx3.latest, "v2.0.0");
    assert.deepEqual(
      idx3.versions.map((v) => v.version),
      ["v2.0.0", "v1.0.0", "v1.0.1"],
    );
    assert.equal(
      JSON.parse(readFileSync(join(out2, "v1.0.0/ruleset.rolemodel.json"), "utf8")).rules.definitions[
        "test.system"
      ].definitions?.["test.stat.str"]?.default ??
        JSON.parse(readFileSync(join(out2, "v1.0.0/ruleset.rolemodel.json"), "utf8")).rules.definitions[
          "test.stat.str"
        ].default,
      10,
    );

    await assert.rejects(() => buildSite({ target: pkg, version: "../bad", outDir: out2 }), /Invalid site version/);
  });
});

test("buildSite supports site.accent, site.css, and safe Markdown links while blocking unsafe schemes", async () => {
  await withTemp(async (temp) => {
    const pkg = join(temp, "themed-pack");
    const outDir = join(temp, "themed-site");
    makePack(pkg, 10);
    writeFile(
      pkg,
      "rolemodel.yaml",
      readFileSync(join(pkg, "rolemodel.yaml"), "utf8") +
        `  accent: "#9d432c"\n  css: docs/theme.css\n`,
    );
    writeFile(pkg, "docs/theme.css", `.hero { border-bottom-color: #9d432c; }\n`);
    writeFile(
      pkg,
      "docs/home.md",
      `## About\n\nSee [Rolemodel](https://example.com/rolemodel) and [bad](javascript:alert(1)).\n\n<script>alert(1)</script>\n`,
    );

    await buildSite({ target: pkg, version: "v1.0.0", outDir });
    const css = readFileSync(join(outDir, "style.css"), "utf8");
    const customCss = readFileSync(join(outDir, "custom.css"), "utf8");
    const indexHtml = readFileSync(join(outDir, "index.html"), "utf8");
    const versionHtml = readFileSync(join(outDir, "v1.0.0/index.html"), "utf8");

    assert.match(css, /--accent:\s*#9d432c;/);
    assert.match(customCss, /border-bottom-color:\s*#9d432c/);
    assert.match(indexHtml, /href="custom\.css"/);
    assert.match(versionHtml, /href="\.\.\/custom\.css"/);
    assert.match(indexHtml, /<a href="https:\/\/example\.com\/rolemodel" rel="noopener noreferrer">Rolemodel<\/a>/);
    assert.doesNotMatch(indexHtml, /href="javascript:/i);
    assert.doesNotMatch(indexHtml, /<script>/i);
  });
});

test("build-spa emits static index.html, style.css, and app.js without server meta tags", async () => {
  await withTemp(async (temp) => {
    const outDir = join(temp, "dist-spa");
    execFileSync(process.execPath, ["scripts/build-spa.mjs", "--out", outDir], { encoding: "utf8" });
    const html = readFileSync(join(outDir, "index.html"), "utf8");
    assert.ok(existsSync(join(outDir, "style.css")));
    assert.ok(existsSync(join(outDir, "app.js")));
    assert.doesNotMatch(html, /rolemodel-api/);
    assert.doesNotMatch(html, /rolemodel-preload/);
  });
});
