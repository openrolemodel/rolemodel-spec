import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { compileDefinitions, compileModule } from "../src/authoring.mjs";
import { parseRolemodel } from "../src/documents.mjs";

function runCli(...args) {
  try {
    execFileSync(process.execPath, ["scripts/compile.mjs", ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.fail("Expected CLI to exit nonzero");
  } catch (error) {
    assert.equal(error.status, 1);
    return error.stderr;
  }
}

test("CLI reports a single focused error for unknown expression operators and unknown kinds", () => {
  const op = runCli("examples/invalid/unknown-operator.json");
  assert.match(op, /error\[schema\.enum\]: .*Unknown operator "customMagic"/);
  assert.match(op, /unknown-operator\.json:29:59/);
  assert.equal((op.match(/^error\[/gm) ?? []).length, 1);

  const doc = JSON.parse(readFileSync("examples/invalid/unknown-operator.json", "utf8"));
  doc.rules.definitions["invalid.system.core"].mechanics[0].expression = { kind: "operatr" };
  assert.throws(
    () => parseRolemodel(JSON.stringify(doc, null, 2), "json", "bad-kind.json"),
    (err) => {
      assert.match(err.message, /error\[schema\.kind\]: .*Unknown kind "operatr"/);
      assert.match(err.message, /Did you mean "operator"\?/);
      assert.equal((err.message.match(/^error\[/gm) ?? []).length, 1);
      return true;
    },
  );
});

test("semantic diagnostics point to both duplicate definitions, selection, modifier phase and override chains", () => {
  const dup = runCli("examples/invalid/duplicate-nested-definition.json");
  assert.match(dup, /error\[definition\.duplicateId\]/);
  assert.match(dup, /duplicate-nested-definition\.json:26:7/);
  assert.match(dup, /note: First defined here at .*duplicate-nested-definition\.json:20:11/);
  assert.match(dup, /help: Give each definition a unique ID\./);

  const sel = runCli("examples/invalid/invalid-selection.json");
  assert.match(sel, /error\[selection\.cardinality\]/);
  assert.match(sel, /invalid-selection\.json:12:39/);

  const mod = runCli("examples/invalid/wrong-modifier-phase.json");
  assert.match(mod, /error\[modifier\.phaseOperation\]/);
  assert.match(mod, /wrong-modifier-phase\.json:20:83/);
  assert.match(mod, /help: Phase "add" only supports: add\./);

  const cyc = runCli("examples/invalid/override-cycle.json");
  assert.match(cyc, /invalid\.feature\.one both replaces and is replaced/);
  assert.match(cyc, /invalid\.feature\.two both replaces and is replaced/);
  assert.match(cyc, /help: Have each replacement target an original definition directly\./);
});

test("authoring reports multiple independent errors with formula typo spans and suggestions", () => {
  const yaml = [
    "activation: demo.act",
    "aliases:",
    "  Strength: demo.str",
    "capability demo.one:",
    "  availability: =Strenght + 1",
    "capability demo.two:",
    "  availability: =floro(2.5)",
    "capability demo.three:",
    "  availability: =max(1, )",
  ].join("\n");
  assert.throws(
    () => compileDefinitions(yaml, { file: "hero.yaml" }),
    (err) => {
      assert.equal(err.diagnostics.length, 3);
      assert.match(err.message, /error\[reference\.unknown\]: Unknown reference Strenght/);
      assert.match(err.message, /hero\.yaml:5:18/);
      assert.match(err.message, /Did you mean "Strength"\?/);
      assert.match(err.message, /error\[formula\.syntax\]: Unknown function floro/);
      assert.match(err.message, /hero\.yaml:7:18/);
      assert.match(err.message, /Did you mean "floor"\?/);
      assert.match(err.message, /error\[formula\.syntax\]: Expected an expression/);
      assert.match(err.message, /hero\.yaml:9:25/);
      return true;
    },
  );
});

test("duplicate YAML keys show both declarations and JSON syntax errors point to the offending token", () => {
  const duplicate = [
    "activation: demo.act",
    "capability demo.one:",
    "  name: First",
    "  name: Second",
  ].join("\n");
  assert.throws(
    () => compileDefinitions(duplicate, { file: "dup.yaml" }),
    (err) => {
      assert.match(err.message, /error\[DUPLICATE_KEY\]: Map keys must be unique\. "name" is defined twice\./);
      assert.match(err.message, /dup\.yaml:4:3/);
      assert.match(err.message, /note: First defined here at dup\.yaml:3:3/);
      return true;
    },
  );

  assert.throws(
    () => parseRolemodel('{\n  "a": 1,\n  "b": \n}', "json", "bad.json"),
    (err) => {
      assert.match(err.message, /error\[json\.syntax\]/);
      assert.match(err.message, /bad\.json:4:1/);
      assert.match(err.message, /help: Check the quotes, commas and closing brackets/);
      return true;
    },
  );
});

test("document formulas collect multiple independent errors across definitions", () => {
  const doc = JSON.parse(readFileSync("examples/valid/spellcaster.rolemodel.json", "utf8"));
  doc.aliases = { Will: "dusk.will" };
  const flare = doc.rules.definitions["dusk.system"].definitions["dusk.flare"].capability;
  flare.availability = "=Wll > 0";
  flare.costs = { "dusk.slots": "=floro(1.5)" };
  assert.throws(
    () => parseRolemodel(JSON.stringify(doc, null, 2), "json", "mage.json"),
    (err) => {
      assert.equal(err.diagnostics.length, 2);
      assert.match(err.message, /Unknown reference Wll/);
      assert.match(err.message, /Did you mean "Will"\?/);
      assert.match(err.message, /Unknown function floro/);
      assert.match(err.message, /Did you mean "floor"\?/);
      return true;
    },
  );
});

test("reference.kind shows where the mismatched target was defined", () => {
  const doc = JSON.parse(readFileSync("examples/valid/minimal.rolemodel.json", "utf8"));
  doc.rules.definitions["example.feature.note"] = {
    id: "example.feature.note",
    kind: "feature",
    name: "Note",
    sourceRef: "example.source.core",
    automation: { coverage: "complete" },
  };
  doc.document.systemRef = "example.feature.note";
  assert.throws(
    () => parseRolemodel(JSON.stringify(doc, null, 2), "json", "kind.json"),
    (err) => {
      assert.match(err.message, /error\[reference\.kind\]: document\.systemRef requires system, but example\.feature\.note is feature/);
      assert.match(err.message, /note: Defined here at kind\.json:/);
      return true;
    },
  );
});

test("aliased protocol.kind points to the alias on the conformsTo line", () => {
  const mage = JSON.parse(readFileSync("examples/valid/spellcaster.rolemodel.json", "utf8"));
  const yaml = [
    "sourceRef: dusk.source",
    "using:",
    "  dusk: [attack: Attack]",
    "protocol Attack:",
    "  appliesTo: capability",
    "type dusk.axe:",
    "  conformsTo: [Attack]",
  ].join("\n");
  assert.throws(
    () => compileModule(mage, yaml, { file: "rules.yaml" }),
    (err) => {
      assert.match(err.message, /error\[protocol\.kind\]: dusk\.axe is a type\. dusk\.attack applies only to capability\./);
      assert.match(err.message, /rules\.yaml:7:16/);
      assert.match(err.message, /conformsTo: \[Attack\]/);
      assert.match(err.message, /\^\^\^\^\^\^/);
      assert.match(err.message, /help: Consider granting a capability that conforms to dusk\.attack\./);
      return true;
    },
  );
});

test("invalid appliesTo shapes emit a single focused schema diagnostic", () => {
  const mage = JSON.parse(readFileSync("examples/valid/spellcaster.rolemodel.json", "utf8"));
  for (const [value, pattern] of [
    ["[]", /minItems|fewer than 1/],
    ["[type, type]", /uniqueItems|duplicate/],
    ["[type, capabilty]", /Did you mean "capability"\?/],
    ["protocol", /Unknown 0|Unknown appliesTo|protocol/],
  ]) {
    const yaml = `sourceRef: dusk.source\nprotocol dusk.a:\n  appliesTo: ${value}\n`;
    assert.throws(
      () => compileModule(mage, yaml, { file: "proto.yaml" }),
      (err) => {
        assert.equal((err.message.match(/^error\[/gm) ?? []).length, 1, err.message);
        assert.match(err.message, pattern);
        return true;
      },
      value,
    );
  }
});
