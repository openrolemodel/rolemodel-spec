import test from "node:test";
import assert from "node:assert/strict";
import { compileModule } from "../src/authoring.mjs";
import { parseRolemodel, stringifyRolemodel } from "../src/documents.mjs";
import { resolve } from "../src/resolver.mjs";
import minimal from "../examples/valid/minimal.rolemodel.json" with { type: "json" };

const source = `
type example.hero:
  sourceRef: example.source.core
  grants: [Wizard, Wizard.Focus]
  definitions:
    type Wizard:
      grants: [Focus]
      definitions:
        feature Focus:
          name: Localised name
          grants: [example.hero.focus]
    feature Focus:
      name: Outer
`;
test("Forward, relative, shadowed and fully qualified references survive both formats", () => {
  const doc = compileModule(minimal, source);
  const hero = doc.rules.definitions["example.hero"];
  const wizard = hero.definitions["example.hero.wizard"];
  assert.deepEqual(
    hero.mechanics.map((m) => m.definitionRef),
    ["example.hero.wizard", "example.hero.wizard.focus"],
  );
  assert.equal(wizard.mechanics[0].definitionRef, "example.hero.wizard.focus");
  assert.equal(
    wizard.definitions["example.hero.wizard.focus"].mechanics[0].definitionRef,
    "example.hero.focus",
  );
  assert(!resolve(doc).active.includes("example.hero.wizard.focus"));
  for (const format of ["json", "yaml"]) {
    const text = stringifyRolemodel(doc, format);
    assert.match(text, /Wizard\.Focus/);
    assert.deepEqual(parseRolemodel(text, format), doc);
  }
});
test("Explicit local aliases win over siblings and full IDs stay usable", () => {
  const doc = compileModule(
    minimal,
    source.replace(
      "grants: [Focus]",
      "aliases: {Focus: example.hero.focus}\n      grants: [Focus, example.hero.wizard.focus]",
    ),
  );
  const wizard = doc.rules.definitions["example.hero"].definitions["example.hero.wizard"];
  assert.deepEqual(
    wizard.mechanics.map((m) => m.definitionRef),
    ["example.hero.focus", "example.hero.wizard.focus"],
  );
  for (const format of ["json", "yaml"])
    assert.deepEqual(parseRolemodel(stringifyRolemodel(doc, format), format), doc);
});
test("Nested declaration collisions are errors", () => {
  assert.throws(
    () => compileModule(minimal, source + "    feature example.hero.focus: {}\n"),
    /Duplicate declaration/,
  );
});

test("Ambiguous names list both qualified candidates and a correction", () => {
  const bad = source + "type example.other:\n  sourceRef: example.source.core\n  grants: [Focus]\n";
  assert.throws(
    () => compileModule(minimal, bad),
    (error) => {
      assert.match(error.message, /reference.ambiguous/);
      assert.match(error.message, /example.hero.focus, example.hero.wizard.focus/);
      return true;
    },
  );
  assert.doesNotThrow(() =>
    compileModule(
      minimal,
      bad.replace(
        "type example.other:\n  sourceRef: example.source.core\n  grants: [Focus]",
        "type example.other:\n  sourceRef: example.source.core\n  grants: [example.hero.focus]",
      ),
    ),
  );
});

test("System vocabulary and scoped formulas work in separate modules and complete files", () => {
  const base = structuredClone(minimal);
  base.rules.definitions["example.system.core"].aliases = {
    Core: "example.system.core",
    Book: "example.source.core",
  };
  const doc = compileModule(
    base,
    `
type example.traveller:
  sourceRef: Book
  definitions:
    type Guard:
      derive:
        Total: =Strength + 1
      definitions:
        value Strength:
          valueType: integer
          default: 2
        value Total:
          valueType: integer
`,
  );
  for (const format of ["json", "yaml"]) {
    const text = stringifyRolemodel(doc, format);
    assert.match(text, /=Strength \+ 1/);
    assert.deepEqual(parseRolemodel(text, format), doc);
  }
});

test("A child shadowing a document alias keeps its qualified declaration on export", () => {
  const doc = compileModule(
    minimal,
    `
aliases: {Focus: example.focus}
type example.hero:
  sourceRef: example.source.core
  grants: [Focus]
  definitions:
    feature Focus: {}
feature example.focus:
  sourceRef: example.source.core
`,
  );
  assert.equal(doc.rules.definitions["example.hero"].mechanics[0].definitionRef, "example.hero.focus");
  for (const format of ["json", "yaml"]) {
    assert.deepEqual(parseRolemodel(stringifyRolemodel(doc, format), format), doc);
  }
});
