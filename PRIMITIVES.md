# Rolemodel primitive review

The current model can express a shared action budget, a once-per-kind reaction,
and an escalating penalty with the same primitives. Keep activation as a
presentation category. Put the actual constraint on the capability or on
a protocol it conforms to. A reaction offered by several items can then
charge the same allowance while unrelated reactions remain available.

## Findings in priority order

1. **High for shared play — proposals can become stale.**
   [applyProposal](src/resolver.mjs) rechecks links and blocks projected levels,
   but resource writes are absolute. Two clients can both spend the last
   point and submit the same zero balance. The host must discard proposals
   after an edit. Before supporting concurrent edits, bind proposals to a
   document revision, reject mismatches and re-resolve before retrying.
   A regression test should submit two different uses from one revision
   and accept only the first.
2. **Medium — event timing depends on the caller.**
   [Event processing](src/events.mjs) checks that an event is active. It
   cannot distinguish two legitimate occurrences from a repeated tap.
   For example, Start turn twice can grant two dice while raging.
   Add optional event availability conditions using the same expression
   evaluation as capability conditions. Test repeated boundaries as well
   as an explicit correction by the player. Keep phase names in system data.
3. **Medium — ownership has one fixed destination.**
   [Capability resolution](src/capabilities.mjs) supports the actor and
   document root. A rune on a sword can draw from the hero or its own pool.
   It cannot name the sword’s pool through the rune’s link. Add a
   relationship-relative resource reference when a system needs this.
   Check two independently enchanted weapons and a missing link.
4. **Medium — changing activation does not change the price.**
   The [Nimble importer](systems/nimble/scripts/nimble.mjs) assigns protocols
   at import time. A later feature that changes only an activation label
   leaves the old costs and timing in place. Publish price and timing as
   modifiable properties for abilities with variable modes. Test a
   temporary free use that retains its own limited pool.
5. **Lower priority — rolls describe dice, not outcomes.**
   [Roll evaluation](src/rolls.mjs) preserves held results and discarded dice.
   A rolled total alone cannot decide a miss, critical, or target save.
   Keep those decisions with the player until there is a second example
   to test a general outcome model against.

## Evidence

- [Composition tests](tests/composition.test.mjs) cover a rune spending
  local and owner resources, inherited protocol deduplication, and counters.
- [Roll tests](tests/rolls.test.mjs) cover signed adjustments, tie order,
  held results and limits.
- [Nimble tests](systems/nimble/tests/nimble.test.mjs) switch between attacks,
  throws and weapons, check target save advantage, and carry reaction
  spending into the next turn.
- [Browser tests](systems/nimble/tests/browser.mjs) distinguish preview from
  commitment and verify the displayed roll, spent actions and reaction lockout.
