import test from "node:test";
import assert from "node:assert/strict";
import { emptyMovement, movementView, reconcile, spendMovement } from "../src/movement.mjs";

function setup(selection = "automatic", first = {}, second = {}) {
  const movement = emptyMovement();
  reconcile(movement, 2, "a");
  reconcile(movement, 8, "b");
  return movementView(
    { movement },
    { points: { ref: "pool", current: 8 } },
    {
      pool: { movement: { selection, timing: "turn", combinable: true, terrain: { road: 1, mud: 2 } } },
      a: { movementGrant: first },
      b: { movementGrant: second },
    },
  );
}

const road = (distance) => ({ terrain: "road", distance });

test("Automatic allocation combines grants in order, tracking cost separately from distance", () => {
  const view = setup();
  const { ledger, event, remaining } = spendMovement(view, {
    segments: [road(3), { terrain: "mud", distance: 2 }],
  });
  assert.deepEqual(event, { distance: 5, cost: 7, turnDistance: 5, grantIds: [1, 2] });
  assert.equal(remaining, 1);
  assert.deepEqual(
    ledger.grants.map((g) => [g.distanceTravelled, g.spent]),
    [
      [2, 2],
      [3, 5],
    ],
  );
  assert.equal(view.grants[0].remaining, 2);
  const cheaper = setup("automatic", {}, { terrain: { mud: 1 } });
  assert.deepEqual(
    spendMovement(cheaper, { segments: [{ terrain: "mud", distance: 1 }] }).event.grantIds,
    [2],
  );
});

test("An immediate exclusive grant must cover the whole route and expires at the stop", () => {
  const view = setup("automatic", { timing: "immediate", combinable: false });
  const { event, remaining } = spendMovement(view, { segments: [road(1), road(2)] });
  assert.deepEqual(event.grantIds, [2]);
  assert.equal(remaining, 3);
  const { ledger } = spendMovement(view, { segments: [road(1)], complete: false });
  const open = { ...view, ...ledger, grants: ledger.grants.map((g, i) => ({ ...view.grants[i], ...g })) };
  assert.throws(() => spendMovement(open, { segments: [road(2)] }), /Insufficient/);
  assert.equal(spendMovement(open, { segments: [] }).event.distance, 1);
});

test("Player choice requires a grant and explicit actions restrict the source", () => {
  const view = setup("playerChoice");
  assert.throws(() => spendMovement(view, { segments: [road(1)] }), /Select/);
  assert.deepEqual(spendMovement(view, { segments: [{ ...road(1), grantId: 2 }] }).event.grantIds, [2]);
  const pinned = { ...setup("explicit"), sourceRef: "b" };
  assert.deepEqual(spendMovement(pinned, { segments: [road(2)] }).event.grantIds, [2]);
  assert.throws(() => spendMovement(pinned, { segments: [{ ...road(1), grantId: 1 }] }), /Insufficient/);
});

test("Invalid reports fail atomically and leaps require a matching type", () => {
  const view = setup("automatic", { type: "leap" });
  for (const segment of [road(-1), road(0), road(1.5), road(7), { distance: 1, terrain: "water" }])
    assert.throws(() => spendMovement(view, { segments: [road(1), segment] }));
  assert.throws(() => spendMovement(view, { segments: [] }));
  assert.equal(view.turnDistance, 0);
  assert.deepEqual(spendMovement(view, { segments: [{ ...road(1), type: "leap" }] }).event.grantIds, [1]);
});
