import { test } from "node:test";
import assert from "node:assert/strict";
import { compileModule } from "../src/authoring.mjs";
import { resolve } from "../src/resolver.mjs";
import { validate } from "../src/library.mjs";
import mage from "../examples/valid/spellcaster.rolemodel.json" with { type: "json" };

const moduleSource = `
sourceRef: dusk.source
aliases:
  School: dusk.school
  Discipline: dusk.discipline
  Music: dusk.music
  Painting: dusk.painting
  Will: dusk.will
protocol School: {}
protocol Discipline:
  properties:
    school: {type: reference, conformsTo: School}
  rank: =school.rank
protocol dusk.special:
  conformsTo: [Discipline]
progression Music:
  conformsTo: [School]
  milestones:
    - level: 1
      choiceRefs: [dusk.focus]
progression Painting:
  conformsTo: [School]
choice dusk.focus:
  selection:
    conformsTo: Discipline
    where: {school: Music}
progression dusk.song:
  conformsTo: [dusk.special]
  school: Music
  milestones:
    - level: 1
      grants: [dusk.harmony]
progression dusk.oils:
  conformsTo: [Discipline]
  school: Painting
feature dusk.harmony: {}
`;

function build(extra = "") {
  const doc = compileModule(mage, moduleSource + extra);
  doc.character.build.advancement = {
    attainedLevel: 1,
    steps: [{ level: 1, progressionRef: "dusk.music", progressionLevel: 1 }],
    selections: [{ choiceRef: "dusk.focus", optionRefs: ["dusk.song"] }],
  };
  return validate(doc);
}

test("Inherited reference properties filter candidates before activation", () => {
  const doc = build();
  const result = resolve(doc);
  assert.deepEqual(result.decisions["dusk.focus"].eligibleRefs, ["dusk.song"]);
  assert.equal(result.progressionLevels["dusk.song"], 1);
  assert(result.active.includes("dusk.harmony"));
  doc.character.build.advancement.selections[0].optionRefs = ["dusk.oils"];
  assert.throws(() => validate(doc), /does not satisfy/);
  doc.character.build.advancement.selections = [];
  doc.character.build.advancement.steps[0].progressionRef = "dusk.song";
  assert.throws(() => validate(doc), /derives its rank/);
});

test("Rank formulas accept character level and value references, and isolate illegal results", () => {
  const result = resolve(
    build(`
type dusk.mage:
  grants: [dusk.training, dusk.broken]
progression dusk.training:
  rank: =owner.level + owner.Will
progression dusk.broken:
  rank: =Will / 3
`),
  );
  assert.equal(result.progressionLevels["dusk.training"], 3);
  assert.equal(result.progressionLevels["dusk.broken"], undefined);
  assert(result.diagnostics.some((d) => d.code === "rank.unresolved"));
  assert(result.active.includes("dusk.harmony"));
});

test("Invalid protocol relationships and rank cycles fail compilation", () => {
  for (const [source, message] of [
    [
      "progression dusk.bad: {conformsTo: [Discipline], school: Music, typo: Music}",
      /no protocol declaring typo/,
    ],
    [
      "progression dusk.bad: {conformsTo: [Discipline], school: Music, rank: '=missing.rank'}",
      /no declared reference property missing/,
    ],
    ["progression dusk.bad: {conformsTo: [School, Discipline], school: dusk.bad}", /Rank cycle/],
    [
      "protocol dusk.second: {rank: '=owner.level'}\nprogression dusk.bad: {conformsTo: [Discipline, dusk.second], school: Music}",
      /inherits multiple ranks/,
    ],
  ])
    assert.throws(() => build(source), message);
});
