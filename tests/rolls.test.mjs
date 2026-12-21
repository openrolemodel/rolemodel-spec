import { test } from "node:test";
import assert from "node:assert/strict";
import { roll } from "../src/rolls.mjs";
test("Signed adjustments discard earliest ties on the first rolled component only", () => {
  const dice = [
    { kind: "dice", count: 2, faces: 10, modifier: 1 },
    { kind: "rolledDie", faces: 4, result: 4 },
    { kind: "dice", count: 1, faces: 6 },
  ];
  const run = (adjustment) => {
    const samples = [0.8, 0.2, 0.8, 0.9, 0];
    const result = roll(dice, () => samples.shift(), adjustment);
    assert.equal(samples.length, 0);
    assert.equal(result[1].total, 4);
    assert.deepEqual(result[2].rolls, [1]);
    return result[0];
  };
  assert.deepEqual(run(-2), { rolls: [3, 9], discarded: [9, 10], total: 13, label: undefined, modifier: 1 });
  assert.deepEqual(run(2).rolls, [9, 10]);
  assert.throws(() => roll(dice, Math.random, 1000));
  assert.throws(() => roll(dice, Math.random, 0.5));
});
