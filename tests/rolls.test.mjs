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
    const { dice: items, drops, group, size, faces, ...summary } = result[0];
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
