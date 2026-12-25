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

test("One protocol can require a fixed reference and a calculated value in both encodings", async () => {
  const { parseRolemodel, stringifyRolemodel } = await import("../src/documents.mjs");
  const source = moduleSource
    .replace(
      "protocol dusk.special:",
      `
protocol dusk.special:
  properties:
    cost: {type: value, valueType: integer}`,
    )
    .replace("progression dusk.song:", "progression dusk.song:\n  cost: Will");
  const doc = compileModule(mage, source);
  const song = doc.rules.definitions["dusk.song"];
  assert.deepEqual(song.propertyRefs, { school: "dusk.music", cost: "dusk.will" });
  for (const format of ["json", "yaml"]) {
    const decoded = parseRolemodel(stringifyRolemodel(doc, format), format);
    assert.deepEqual(decoded.rules.definitions["dusk.song"], song);
  }
  assert.throws(
    () => compileModule(mage, source.replace("valueType: integer", "valueType: boolean")),
    /cost requires boolean/,
  );
  assert.throws(
    () => compileModule(mage, source.replace("cost: Will", "propertyRefs: {cost: Will}\n  cost: Will")),
    /Repeated property/,
  );
  assert.throws(
    () => compileModule(mage, source.replace("cost: {type", "school: {type")),
    /incompatible declarations/,
  );
});

test("Kind constraints survive both encodings and filter concrete candidates through inherited protocols", async () => {
  const { parseRolemodel, stringifyRolemodel } = await import("../src/documents.mjs");
  const source = `
sourceRef: dusk.source
protocol dusk.attack: {appliesTo: capability}
protocol dusk.melee: {conformsTo: [dusk.attack]}
protocol dusk.named: {appliesTo: [feature, capability]}
capability dusk.swing:
  activation: dusk.invoke
  conformsTo: [dusk.melee, dusk.named]
choice dusk.pick:
  selection: {conformsTo: dusk.attack}
type dusk.mage:
  grants: [dusk.pick]
`;
  const doc = compileModule(mage, source);
  for (const format of ["json", "yaml"]) {
    const decoded = parseRolemodel(stringifyRolemodel(doc, format), format);
    assert.deepEqual(decoded.rules.definitions["dusk.named"].appliesTo, ["feature", "capability"]);
    assert.deepEqual(resolve(decoded).decisions["dusk.pick"].eligibleRefs, ["dusk.swing"]);
  }
  assert.throws(
    () => compileModule(mage, source + "type dusk.axe: {conformsTo: [dusk.melee]}"),
    /dusk.axe is a type.*dusk.melee applies only to capability/,
  );
  for (const invalid of ["unknown", "[]", "[type, type]"])
    assert.throws(() => compileModule(mage, source.replace("[feature, capability]", invalid)));
});

test("Choices can scope options to their own children with within and strict implicit defaults", async () => {
  const { parseRolemodel, stringifyRolemodel } = await import("../src/documents.mjs");
  const source = `
sourceRef: dusk.source
namespace: dusk.hero
choice StatIncrease:
  name: Stat Increase
  feature Str:
    name: STR
    modify: [{targetValueRef: dusk.will, phase: add, operation: add, priority: 10, value: 1}]
  feature Dex:
    name: DEX
    modify: [{targetValueRef: dusk.will, phase: add, operation: add, priority: 10, value: 2}]
choice StatIncrease2:
  name: Second Stat Increase
  choice:
    minimum: 1
    maximum: 1
    optionFilter: {kind: feature, within: StatIncrease}
choice Explicit:
  name: Filtered
  selection: {kind: feature, within: self}
  value Helper: {valueType: integer}
  feature PickA: {name: Pick A}
type dusk.mage:
  grants: [StatIncrease, StatIncrease2, Explicit]
`;
  const doc = compileModule(mage, source);
  const res = resolve(doc);
  assert.deepEqual(res.decisions["dusk.hero.StatIncrease"].eligibleRefs, [
    "dusk.hero.StatIncrease.Str",
    "dusk.hero.StatIncrease.Dex",
  ]);
  assert.deepEqual(res.decisions["dusk.hero.StatIncrease2"].eligibleRefs, [
    "dusk.hero.StatIncrease.Str",
    "dusk.hero.StatIncrease.Dex",
  ]);
  assert.deepEqual(res.decisions["dusk.hero.Explicit"].eligibleRefs, [
    "dusk.hero.Explicit.PickA",
  ]);
  for (const format of ["json", "yaml"]) {
    const out = stringifyRolemodel(doc, format);
    assert.deepEqual(parseRolemodel(out, format), doc);
  }
  doc.character.build.advancement = {
    attainedLevel: 0,
    steps: [],
    selections: [
      { choiceRef: "dusk.hero.StatIncrease", optionRefs: ["dusk.hero.Explicit.PickA"] },
    ],
  };
  assert.throws(() => validate(doc), /is not declared within/);
  assert.throws(
    () =>
      compileModule(
        mage,
        `
sourceRef: dusk.source
choice dusk.bad:
  feature One: {}
  value Helper: {valueType: integer}
`,
      ),
    /mixed or non-selectable child definitions/,
  );
  assert.throws(
    () =>
      compileModule(
        mage,
        `
sourceRef: dusk.source
choice dusk.bad:
  feature One: {}
  capability Two: {activation: dusk.invoke}
`,
      ),
    /mixed or non-selectable child definitions/,
  );
  assert.throws(
    () =>
      compileModule(
        mage,
        `
sourceRef: dusk.source
choice dusk.bad:
  value Helper: {valueType: integer}
`,
      ),
    /mixed or non-selectable child definitions/,
  );
  assert.throws(
    () =>
      compileModule(
        mage,
        `
sourceRef: dusk.source
choice dusk.bad:
  selection: {kind: feature, within: dusk.missing}
`,
      ),
    /dusk.missing/,
  );
});

test("Query definitions return active matches, exclude duplicates on choices and expose formula counts", async () => {
  const { parseRolemodel, stringifyRolemodel } = await import("../src/documents.mjs");
  const source = `
sourceRef: dusk.source
namespace: dusk.hero
protocol Option:
  appliesTo: feature
feature Alpha:
  conformsTo: [Option]
feature Beta:
  conformsTo: [Option]
feature Unlisted: {}
query ActiveOptions:
  name: Options
  conformsTo: Option
choice PickOne:
  optionFilter: {conformsTo: Option, exclude: ActiveOptions}
choice PickTwo:
  minimum: 0
  maximum: 2
  optionFilter: {conformsTo: Option, exclude: ActiveOptions}
query ActiveStats:
  kind: feature
  within: Stat1
choice Stat1:
  optionFilter: {kind: feature, within: self, exclude: ActiveStats}
  feature Str: {}
  feature Dex: {}
choice Stat2:
  optionFilter: {kind: feature, within: Stat1, exclude: ActiveStats}
value PickCount:
  valueType: integer
feature CheckBonus:
  requirements: =count(ActiveOptions) >= 2 && contains(ActiveOptions, "dusk.hero.Alpha")
type dusk.mage:
  grants: [PickOne, PickTwo, Stat1, Stat2, PickCount, CheckBonus]
  derive:
    PickCount: =count(ActiveOptions)
`;
  const doc = compileModule(mage, source);
  const defs = {};
  const walk = (t) => {
    for (const d of Object.values(t)) {
      defs[d.id] = d;
      if (d.definitions) walk(d.definitions);
    }
  };
  walk(doc.rules.definitions);
  assert.deepEqual(defs["dusk.hero.ActiveOptions"].query, { conformsTo: "dusk.hero.Option" });
  assert.deepEqual(defs["dusk.hero.PickOne"].choice, {
    minimum: 1,
    maximum: 1,
    optionFilter: { conformsTo: "dusk.hero.Option", exclude: "dusk.hero.ActiveOptions" },
  });
  assert.deepEqual(defs["dusk.hero.PickTwo"].choice, {
    minimum: 0,
    maximum: 2,
    optionFilter: { conformsTo: "dusk.hero.Option", exclude: "dusk.hero.ActiveOptions" },
  });
  assert.deepEqual(defs["dusk.hero.ActiveStats"].query, {
    kind: "feature",
    within: "dusk.hero.Stat1",
  });
  const empty = resolve(doc);
  assert.deepEqual(empty.queries["dusk.hero.ActiveOptions"], []);
  assert.equal(empty.values["dusk.hero.PickCount"], 0);
  assert(!empty.active.includes("dusk.hero.CheckBonus"));
  assert.deepEqual(empty.decisions["dusk.hero.Stat2"].eligibleRefs, [
    "dusk.hero.Stat1.Str",
    "dusk.hero.Stat1.Dex",
  ]);
  for (const format of ["json", "yaml"]) {
    assert.deepEqual(parseRolemodel(stringifyRolemodel(doc, format), format), doc);
  }
  const picked = structuredClone(doc);
  picked.character.build.advancement = {
    attainedLevel: 0,
    steps: [],
    selections: [
      { choiceRef: "dusk.hero.PickOne", optionRefs: ["dusk.hero.Alpha"] },
      { choiceRef: "dusk.hero.PickTwo", optionRefs: ["dusk.hero.Beta"] },
      { choiceRef: "dusk.hero.Stat1", optionRefs: ["dusk.hero.Stat1.Str"] },
      { choiceRef: "dusk.hero.Stat2", optionRefs: ["dusk.hero.Stat1.Dex"] },
    ],
  };
  const resolved = resolve(validate(picked));
  assert.deepEqual(resolved.queries["dusk.hero.ActiveOptions"], ["dusk.hero.Alpha", "dusk.hero.Beta"]);
  assert.deepEqual(resolved.queries["dusk.hero.ActiveStats"], ["dusk.hero.Stat1.Dex", "dusk.hero.Stat1.Str"]);
  assert.equal(resolved.values["dusk.hero.PickCount"], 2);
  assert(resolved.active.includes("dusk.hero.CheckBonus"));

  // Duplicate pick fails when both choices exclude the same query.
  const dup = structuredClone(picked);
  dup.character.build.advancement.selections[1].optionRefs = ["dusk.hero.Alpha"];
  assert.throws(() => validate(dup), /is excluded because it is already in/);

  // Pick outside choice protocol fails.
  const badOpt = structuredClone(picked);
  badOpt.character.build.advancement.selections[0].optionRefs = ["dusk.hero.Unlisted"];
  assert.throws(() => validate(badOpt), /does not satisfy the protocol/);

  // Direct grant of a matching option appears in query and excludes it from choices.
  const granted = compileModule(doc, "sourceRef: dusk.source\ntype dusk.mage: { grants: [dusk.hero.Alpha] }");
  const grantedRes = resolve(granted);
  assert.deepEqual(grantedRes.queries["dusk.hero.ActiveOptions"], ["dusk.hero.Alpha"]);
  assert.equal(grantedRes.values["dusk.hero.PickCount"], 1);
  assert(!grantedRes.decisions["dusk.hero.PickOne"].eligibleRefs.includes("dusk.hero.Alpha"));

  // Duplicate pick in resolver converges without oscillation and marks both choices invalid.
  const rawDup = structuredClone(picked);
  rawDup.character.build.advancement.selections[1].optionRefs = ["dusk.hero.Alpha"];
  const dupRes = resolve(rawDup);
  assert.equal(dupRes.selectionStatuses["dusk.hero.PickOne"], "invalid");
  assert.equal(dupRes.selectionStatuses["dusk.hero.PickTwo"], "invalid");

  // Unknown exclude target, wrong-kind exclude target, and mixing inline with nested fail at compile time.
  assert.throws(
    () =>
      compileModule(
        mage,
        "sourceRef: dusk.source\nchoice dusk.bad: { optionFilter: { kind: feature, exclude: dusk.missing } }",
      ),
    /missing definition dusk\.missing/,
  );
  assert.throws(
    () =>
      compileModule(
        mage,
        "sourceRef: dusk.source\nchoice dusk.bad: { optionFilter: { kind: feature, exclude: dusk.will } }",
      ),
    /requires query, but dusk\.will is value/,
  );
  assert.throws(
    () =>
      compileModule(
        mage,
        "sourceRef: dusk.source\nchoice dusk.bad:\n  minimum: 1\n  choice: {minimum: 1, maximum: 1, optionFilter: {kind: feature}}",
      ),
    /either inline or under choice\/selection/,
  );
});

test("Queries and optionFilters support boolean combinators, richer matchers, composition and scope", async () => {
  const { parseRolemodel, stringifyRolemodel } = await import("../src/documents.mjs");
  const source = `
sourceRef: dusk.source
namespace: dusk.q
protocol Attack:
  appliesTo: capability
protocol Melee:
  appliesTo: capability
protocol Special: {}
feature FireTrick:
  tags: [dusk.tag.fire]
feature IceTrick:
  tags: [dusk.tag.ice]
feature DisabledFire:
  tags: [dusk.tag.fire, dusk.tag.disabled]
capability Slash:
  activation: dusk.invoke
  conformsTo: [Attack, Melee]
capability Bolt:
  activation: dusk.invoke
  conformsTo: [Attack]
capability Ward:
  activation: dusk.invoke
  conformsTo: [Special]
query AllTricks:
  scope: defined
  kind: [feature, capability]
  anyOf:
    - { tagsAny: [dusk.tag.fire, dusk.tag.ice] }
    - { conformsTo: [Attack, Melee] }
  not:
    tagsNone: []
query EnabledElements:
  scope: defined
  kind: feature
  tagsAny: [dusk.tag.fire, dusk.tag.ice]
  tagsNone: [dusk.tag.disabled]
query DefinedAttacks:
  scope: defined
  sourceRef: dusk.source
  activation: dusk.invoke
  conformsTo: Attack
query ActiveElements:
  in: EnabledElements
query AvailableAttacks:
  scope: defined
  in: DefinedAttacks
  exclude: ActiveAttacks
query ActiveAttacks:
  conformsTo: Attack
choice PickElement:
  optionFilter:
    in: EnabledElements
    exclude: ActiveElements
choice PickElement2:
  optionFilter:
    allOf:
      - { in: EnabledElements }
      - { exclude: ActiveElements }
choice PickAttack:
  optionFilter:
    in: AvailableAttacks
type dusk.mage:
  grants: [PickElement, PickElement2, PickAttack, Ward]
`;
  const doc = compileModule(mage, source);
  const res = resolve(doc);
  assert.deepEqual(res.queries["dusk.q.EnabledElements"], ["dusk.q.FireTrick", "dusk.q.IceTrick"]);
  assert.deepEqual(res.queries["dusk.q.DefinedAttacks"], ["dusk.q.Bolt", "dusk.q.Slash"]);
  assert.deepEqual(res.queries["dusk.q.AvailableAttacks"], ["dusk.q.Bolt", "dusk.q.Slash"]);
  assert.deepEqual(res.queries["dusk.q.ActiveElements"], []);
  assert.deepEqual([...res.decisions["dusk.q.PickAttack"].eligibleRefs].sort(), ["dusk.q.Bolt", "dusk.q.Slash"]);
  assert.deepEqual([...res.decisions["dusk.q.PickElement"].eligibleRefs].sort(), ["dusk.q.FireTrick", "dusk.q.IceTrick"]);

  for (const format of ["json", "yaml"]) {
    assert.deepEqual(parseRolemodel(stringifyRolemodel(doc, format), format), doc);
  }

  const picked = structuredClone(doc);
  picked.character.build.advancement = {
    attainedLevel: 0,
    steps: [],
    selections: [
      { choiceRef: "dusk.q.PickElement", optionRefs: ["dusk.q.FireTrick"] },
      { choiceRef: "dusk.q.PickElement2", optionRefs: ["dusk.q.IceTrick"] },
      { choiceRef: "dusk.q.PickAttack", optionRefs: ["dusk.q.Slash"] },
    ],
  };
  const resolved = resolve(validate(picked));
  assert.deepEqual(resolved.queries["dusk.q.ActiveElements"], ["dusk.q.FireTrick", "dusk.q.IceTrick"]);
  assert.deepEqual(resolved.queries["dusk.q.AvailableAttacks"], ["dusk.q.Bolt"]);

  // Nested exclude catches duplicate picks across choices statically.
  const nestedDup = structuredClone(picked);
  nestedDup.character.build.advancement.selections[1].optionRefs = ["dusk.q.FireTrick"];
  assert.throws(() => validate(nestedDup), /is excluded because it is already in/);

  // Defined `in` filter rejects out-of-set selections statically.
  const badIn = structuredClone(picked);
  badIn.character.build.advancement.selections[0].optionRefs = ["dusk.q.DisabledFire"];
  assert.throws(() => validate(badIn), /does not match the option filter/);

  // Query cycles fail validation.
  assert.throws(
    () =>
      compileModule(
        mage,
        `
sourceRef: dusk.source
query dusk.a: { in: dusk.b }
query dusk.b: { allOf: [{ exclude: dusk.a }] }
`,
      ),
    /Query cycle/,
  );

  // Empty query (scope only) fails validation.
  assert.throws(
    () => compileModule(mage, "sourceRef: dusk.source\nquery dusk.empty: { scope: defined }"),
    /at least one filter field/,
  );

  // Unknown sourceRef in filter fails validation.
  assert.throws(
    () => compileModule(mage, "sourceRef: dusk.source\nquery dusk.bad: { sourceRef: dusk.missing }"),
    /missing source dusk\.missing/,
  );

  // Verify tagsAll + conformsTo list (ALL semantics) in AllTricks.
  const combo = compileModule(
    mage,
    `
sourceRef: dusk.source
protocol dusk.p1: {}
protocol dusk.p2: {}
feature dusk.both: { conformsTo: [dusk.p1, dusk.p2] }
feature dusk.one: { conformsTo: [dusk.p1] }
query dusk.bothOnly:
  scope: defined
  conformsTo: [dusk.p1, dusk.p2]
`,
  );
  assert.deepEqual(resolve(combo).queries["dusk.bothOnly"], ["dusk.both"]);
});
