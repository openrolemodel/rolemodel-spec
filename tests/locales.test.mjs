import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildLocaleChain, applyLocaleOverlay } from "../src/locales.mjs";
import { compilePackage } from "../src/packages.mjs";
import rules from "./fixtures/starfarers.rolemodel.json" with { type: "json" };

test("buildLocaleChain returns deduplicated BCP-47 fallback chains", () => {
  assert.deepEqual(buildLocaleChain(undefined), ["en"]);
  assert.deepEqual(buildLocaleChain(undefined, "en-US"), ["en", "en-US"]);
  assert.deepEqual(buildLocaleChain("en"), ["en"]);
  assert.deepEqual(buildLocaleChain("en-AU"), ["en", "en-AU"]);
  assert.deepEqual(buildLocaleChain("fr-CA"), ["en", "fr", "fr-CA"]);
  assert.deepEqual(buildLocaleChain("es"), ["en", "es"]);
});

test("applyLocaleOverlay applies base en, regional overrides, wizard steps, and inputs", () => {
  const dir = mkdtempSync(join(tmpdir(), "rolemodel-locales-"));
  try {
    mkdirSync(join(dir, "en"), { recursive: true });
    mkdirSync(join(dir, "en-AU"), { recursive: true });
    mkdirSync(join(dir, "fr-CA"), { recursive: true });
    writeFileSync(
      join(dir, "en", "voyage.yaml"),
      `namespace: voyage
scout: Base English scout text.
pilot: Base English pilot text.
creation:
  progressionHelp: Base progression help.
  steps:
    0:
      title: Crew
      fields:
        0: { label: Role }
`,
    );
    writeFileSync(
      join(dir, "en-AU", "voyage.yaml"),
      `namespace: voyage
scout:
  summary: AU summary
  rulesText: AU scout text.
  contributions:
    push: { description: Roll again, stage: afterRoll }
`,
    );
    const doc = structuredClone(rules);
    const push = { id: "push", stage: "beforeRoll" };
    doc.rules.definitions["voyage.scout"].contributions = [push];
    applyLocaleOverlay(doc, dir, { locale: "en-AU" });
    assert.deepEqual(push, { id: "push", description: "Roll again", stage: "beforeRoll" });
    assert.equal(doc.document.language, "en-AU");
    assert.equal(doc.rules.definitions["voyage.scout"].rulesText, "AU scout text.");
    assert.equal(doc.rules.definitions["voyage.scout"].presentation.summary, "AU summary");
    assert.equal(doc.rules.definitions["voyage.pilot"].rulesText, "Base English pilot text.");
    assert.equal(doc.rules.definitions["voyage.system"].creation.progressionHelp, "Base progression help.");
    assert.equal(doc.rules.definitions["voyage.system"].creation.steps[0].title, "Crew");
    assert.equal(doc.rules.definitions["voyage.system"].creation.steps[0].fields[0].label, "Role");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compilePackage applies locales directory when compiling a package", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rolemodel-pkg-locale-"));
  try {
    writeFileSync(join(dir, "base.rolemodel.json"), JSON.stringify(rules));
    writeFileSync(
      join(dir, "rolemodel.yaml"),
      `module: github.com/example/starfarers\nrolemodelVersion: "0.2.0"\nbase: base.rolemodel.json\n`,
    );
    mkdirSync(join(dir, "locales", "en"), { recursive: true });
    mkdirSync(join(dir, "locales", "en-GB"), { recursive: true });
    writeFileSync(
      join(dir, "locales", "en", "roles.yaml"),
      `namespace: voyage\nscout: Default English scout.\n`,
    );
    writeFileSync(
      join(dir, "locales", "en-GB", "roles.yaml"),
      `namespace: voyage\nscout: British English scout.\n`,
    );
    const compiled = await compilePackage(dir, { locale: "en-GB" });
    assert.equal(compiled.document.language, "en-GB");
    assert.equal(compiled.rules.definitions["voyage.scout"].rulesText, "British English scout.");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyLocaleOverlay honors explicit fallback lists in locale.yaml", () => {
  const dir = mkdtempSync(join(tmpdir(), "rolemodel-locale-fb-"));
  try {
    mkdirSync(join(dir, "en"), { recursive: true });
    mkdirSync(join(dir, "en-GB"), { recursive: true });
    mkdirSync(join(dir, "en-AU"), { recursive: true });
    writeFileSync(
      join(dir, "en", "voyage.yaml"),
      `namespace: voyage\nscout: US scout.\npilot: US pilot.\n`,
    );
    writeFileSync(
      join(dir, "en-GB", "voyage.yaml"),
      `namespace: voyage\nscout: GB scout.\n`,
    );
    writeFileSync(join(dir, "en-AU", "locale.yaml"), `name: English (Australia)\nfallback: [en-GB, en]\n`);
    writeFileSync(join(dir, "en-AU", "voyage.yaml"), `namespace: voyage\n`);
    const doc = structuredClone(rules);
    applyLocaleOverlay(doc, dir, { locale: "en-AU" });
    assert.equal(doc.rules.definitions["voyage.scout"].rulesText, "GB scout.");
    assert.equal(doc.rules.definitions["voyage.pilot"].rulesText, "US pilot.");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
