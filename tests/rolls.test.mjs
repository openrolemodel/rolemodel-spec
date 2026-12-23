import { test } from "node:test";
import assert from "node:assert/strict";
import { selectItems } from "../src/selections.mjs";
import { roll } from "../src/rolls.mjs";
test("Signed adjustments discard earliest ties on the first rolled component only", () => {
  const dice = [
    { kind: "dice", count: 2, faces: 10, modifier: 1 },
    { kind: "rolledDie", faces: 4, result: 4 },
    { kind: "dice", count: 1, faces: 6 },
  ];
  const run = (adjustment) => {
    const samples = [0.8, 0.2, 0.8, 0.9, 0];
    const config = {
      groups: ["base"],
      steps: [
        { group: "base", operation: "addDice", count: { kind: "literal", value: 2 } },
        {
          group: "base",
          operation: "drop",
          orderBy: "result",
          descending: adjustment < 0,
          count: { kind: "literal", value: 2 },
        },
      ],
    };
    const result = roll(dice, () => samples.shift(), adjustment, config);
    assert.equal(samples.length, 0);
    assert.equal(result[1].total, 4);
    assert.deepEqual(result[2].rolls, [1]);
    const { dice: items, filters, group, size, faces, ...summary } = result[0];
    assert.equal(items.length, 4);
    return summary;
  };
  assert.deepEqual(run(-2), { rolls: [3, 9], discarded: [9, 10], total: 13, label: undefined, modifier: 1 });
  assert.deepEqual(run(2).rolls, [9, 10]);
  assert.throws(() => roll(dice, Math.random, 1000));
  assert.throws(() => roll(dice, Math.random, 0.5));
});

test("Selectors preserve item references and stable ties outside dice", () => {
  const items = [
    { name: "A", active: true, rank: 1 },
    { name: "B", active: false, rank: 3 },
    { name: "C", active: true, rank: 2 },
    { name: "D", active: true, rank: 2 },
  ];
  const selected = selectItems(items, {
    where: { active: true },
    orderBy: "rank",
    descending: true,
    count: 1,
  });
  assert.equal(selected[0], items[2]);
  assert.equal(items[0].name, "A");
});

test("A binding can reselect after a change, separately from editing a kept die", async () => {
  const { filterAndBind } = await import("../src/rolls.mjs");
  const bindings = [
    { id: "top", name: "Top", where: { kept: true }, orderBy: "result", descending: true, count: 1 },
  ];
  const config = {
    bindings,
    groups: ["pool"],
    steps: [{ operation: "drop", group: "pool", orderBy: "result", count: { kind: "literal", value: 1 } }],
  };
  const parts = roll({ kind: "dice", faces: 6, count: 3 }, { request: () => [2, 3, 5] }, 0, config);
  const [low, mid, high] = parts[0].dice;
  high.result = 1;
  assert.equal(high.selections[0].id, "top");
  filterAndBind(parts, bindings);
  assert.equal(high.kept, false);
  assert.equal(low.kept, true);
  assert.equal(mid.selections[0].id, "top");
});

test("planDice reads external values when config.read is provided", async () => {
  const { planDice } = await import("../src/rolls.mjs");
  const config = {
    groups: ["base"],
    steps: [
      {
        operation: "addDice",
        group: "base",
        count: {
          kind: "operator",
          operator: "add",
          args: [
            { kind: "reference", valueRef: "rolemodel.context.roll.adjustment" },
            { kind: "reference", valueRef: "demo.bonusDice" },
          ],
        },
      },
    ],
  };
  const die = { kind: "dice", count: 1, faces: 6 };
  assert.throws(() => planDice(die, 1, config), /Unknown roll plan input demo\.bonusDice/);
  const parts = planDice(die, 1, {
    ...config,
    read: (key) => (key === "demo.bonusDice" ? 2 : undefined),
  });
  assert.equal(parts[0].size, 4);
});

test("keep step handles 4d6kh3, ties, overflow, zero, negative counts, chaining, and reselect", async () => {
  const { planDice, filterAndBind } = await import("../src/rolls.mjs");
  const lit = (value) => ({ kind: "literal", value });
  const keepConfig = (count, extra = []) => ({
    groups: ["pool"],
    steps: [
      { operation: "keep", group: "pool", orderBy: "result", descending: true, count: lit(count) },
      ...extra,
    ],
    bindings: [{ id: "chosen", where: { kept: true }, orderBy: "position", count }],
  });

  // 4d6 keep highest 3 with tie: positions 0 and 2 both roll 2; leftmost tie (pos 0) is kept, pos 2 dropped.
  const fourD6 = roll(
    { kind: "dice", count: 4, faces: 6 },
    { request: () => [2, 5, 2, 4] },
    0,
    keepConfig(3),
  );
  assert.deepEqual(fourD6[0].rolls, [2, 5, 4]);
  assert.deepEqual(fourD6[0].discarded, [2]);
  assert.equal(fourD6[0].total, 11);
  assert.deepEqual(
    fourD6[0].dice.map((d) => d.kept),
    [true, true, false, true],
  );

  // keep count > pool size keeps all dice without throwing.
  const keepAll = roll(
    { kind: "dice", count: 2, faces: 6 },
    { request: () => [3, 5] },
    0,
    {
      groups: ["pool"],
      steps: [{ operation: "keep", group: "pool", orderBy: "result", descending: true, count: lit(5) }],
    },
  );
  assert.deepEqual(keepAll[0].rolls, [3, 5]);
  assert.equal(keepAll[0].discarded, undefined);

  // keep count 0 keeps 0 dice.
  const keepNone = roll(
    { kind: "dice", count: 2, faces: 6 },
    { request: () => [3, 5] },
    0,
    {
      groups: ["pool"],
      steps: [{ operation: "keep", group: "pool", orderBy: "result", descending: true, count: lit(0) }],
    },
  );
  assert.deepEqual(keepNone[0].rolls, []);
  assert.deepEqual(keepNone[0].discarded, [3, 5]);
  assert.equal(keepNone[0].total, 0);

  // Negative keep count throws.
  assert.throws(
    () =>
      planDice(
        { kind: "dice", count: 2, faces: 6 },
        0,
        { groups: ["pool"], steps: [{ operation: "keep", group: "pool", count: lit(-1) }] },
      ),
    /Negative roll count/,
  );

  // Chained drop then keep runs in declared order: [1, 3, 5, 6] drop lowest 1 -> [3, 5, 6], keep lowest 2 -> [3, 5].
  const chained = roll(
    { kind: "dice", count: 4, faces: 6 },
    { request: () => [1, 3, 5, 6] },
    0,
    {
      groups: ["pool"],
      steps: [
        { operation: "drop", group: "pool", orderBy: "result", count: lit(1) },
        { operation: "keep", group: "pool", orderBy: "result", count: lit(2) },
      ],
    },
  );
  assert.deepEqual(chained[0].rolls, [3, 5]);
  assert.deepEqual(chained[0].discarded, [1, 6]);

  // filterAndBind re-evaluates keep steps on reselect.
  fourD6[0].dice[1].result = 1; // 5 -> 1; remaining values [2, 1, 2, 4]
  filterAndBind(fourD6, keepConfig(3).bindings);
  assert.deepEqual(fourD6[0].rolls, [2, 2, 4]);
  assert.deepEqual(fourD6[0].discarded, [1]);
  assert.deepEqual(
    fourD6[0].dice.map((d) => d.kept),
    [true, false, true, true],
  );
});

test("step condition selects Blades-style roll-2-keep-lowest vs roll-N-keep-highest", () => {
  const lit = (value) => ({ kind: "literal", value });
  const adj = { kind: "reference", valueRef: "rolemodel.context.roll.adjustment" };
  const blades = {
    groups: ["pool"],
    steps: [
      {
        operation: "addDice",
        group: "pool",
        count: lit(2),
        condition: { kind: "operator", operator: "lessThanOrEqual", args: [adj, lit(0)] },
      },
      {
        operation: "keep",
        group: "pool",
        orderBy: "result",
        count: lit(1),
        condition: { kind: "operator", operator: "lessThanOrEqual", args: [adj, lit(0)] },
      },
      {
        operation: "addDice",
        group: "pool",
        count: adj,
        condition: { kind: "operator", operator: "greaterThan", args: [adj, lit(0)] },
      },
      {
        operation: "keep",
        group: "pool",
        orderBy: "result",
        descending: true,
        count: lit(1),
        condition: { kind: "operator", operator: "greaterThan", args: [adj, lit(0)] },
      },
    ],
    bindings: [{ id: "chosen", where: { kept: true }, orderBy: "position", count: 1 }],
  };
  const zeroDice = roll({ kind: "dice", count: 0, faces: 6 }, { request: () => [2, 5] }, 0, blades);
  assert.deepEqual(zeroDice[0].rolls, [2]);
  assert.deepEqual(zeroDice[0].discarded, [5]);
  const threeDice = roll({ kind: "dice", count: 0, faces: 6 }, { request: () => [2, 6, 4] }, 3, blades);
  assert.deepEqual(threeDice[0].rolls, [6]);
  assert.deepEqual(threeDice[0].discarded, [2, 4]);
});

test("variable-size bindings evaluate when predicates with $item fields and config.read", () => {
  const lit = (value) => ({ kind: "literal", value });
  const hitsBinding = {
    id: "hits",
    when: {
      kind: "operator",
      operator: "and",
      args: [
        { kind: "reference", valueRef: "rolemodel.context.item.kept" },
        {
          kind: "operator",
          operator: "greaterThanOrEqual",
          args: [
            { kind: "reference", valueRef: "rolemodel.context.item.result" },
            { kind: "reference", valueRef: "demo.target" },
          ],
        },
        {
          kind: "operator",
          operator: "equal",
          args: [{ kind: "reference", valueRef: "rolemodel.context.item.faces" }, lit(6)],
        },
      ],
    },
  };
  const cfg = {
    groups: ["pool"],
    bindings: [hitsBinding],
    read: (key) => (key === "demo.target" ? 5 : undefined),
  };
  const parts = roll({ kind: "dice", count: 5, faces: 6 }, { request: () => [1, 4, 5, 6, 2] }, 0, cfg);
  assert.deepEqual(
    parts[0].dice.filter((d) => d.selections.some((s) => s.id === "hits")).map((d) => d.result),
    [5, 6],
  );
  // Zero matches succeed without throwing.
  const miss = roll({ kind: "dice", count: 3, faces: 6 }, { request: () => [1, 2, 4] }, 0, cfg);
  assert.deepEqual(
    miss[0].dice.filter((d) => d.selections.some((s) => s.id === "hits")),
    [],
  );
  // Unknown $item field throws at runtime.
  assert.throws(
    () =>
      roll(
        { kind: "dice", count: 1, faces: 6 },
        { request: () => [6] },
        0,
        {
          groups: ["pool"],
          bindings: [{ id: "bad", when: { kind: "reference", valueRef: "rolemodel.context.item.bogus" } }],
        },
      ),
    /Unknown die field bogus/,
  );
});
