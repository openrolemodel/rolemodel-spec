---
name: nimble-feature-testing
description: Write or run focused regression tests for Nimble 1e features, reproduce gameplay bugs, verify Guidepost previews and replay, or explain how to test a feature manually. Use for a specific behaviour or change rather than a whole-class coverage audit.
---

# Test a Nimble feature

Start with an observable rule and an expected state transition. For a how-to question, inspect the relevant definitions and give a playable example. For verification, run relevant existing checks. When asked to implement or add coverage, put regression tests beside the closest working example.

## Set up a representative character

- Work from `rolemodel-nimble-1e`. Inspect `tests/helpers.mjs` and the relevant suite. Pass the class explicitly to `create(id, name)` and `add(doc, level, name, hp, skill, path)`. Both default to Berserker. Use the subclass display name for the path.
- Follow the progression through each level and set `doc.character.build.advancement.attainedLevel` consistently. The helpers can select the first eligible option. Inspect the actual choice IDs and explicitly select the desired options. See `berserkerAt` in `tests/berserker.test.mjs`.
- Verify active definitions, selected options, resource capacities and equipment before exercising a rule. A synthetic grant can isolate execution but does not prove that advancement unlocks the feature.
- Use a disposable document. A named live character may have a different build, old embedded rules or a pending action. Inspect only as needed, and keep live state unchanged unless explicitly asked.

## Exercise the actual path

Choose the entry point used in play. Inspect `resolve` before and after `applyProposal`. Use `proposeUse` for capabilities, `proposeEvent` for explicit events, `resourceForm` for staged resource actions and `startOperation` for rolls. Trigger watched events through the underlying resource change. Control dice deterministically and assert how many draws were requested.

Select checks that could expose a real failure.

| Risk | Assertions |
| --- | --- |
| Gating | Just below and at unlock, chosen and unchosen, active and inactive, available and depleted. |
| Costs and limits | Exact balance changes, last action, reset boundary and repeated attempt. A free child attack may still consume ammo and increase the attack count. |
| Optional effects | Accept, skip and cancel separately. Skipping a child can still commit its parent. Verify the offer appears once and only for the correct source. |
| Calculation | Test either side of a threshold, caps and leftover amounts. Check prior selections in previews and applied results independently. |
| Persistence | Save and reopen an in-progress sequence. Verify source, remaining units and totals. Replay recorded decisions and dice without another draw or charge. |
| Presentation | Check web and terminal where affected. Assert meaningful labels, correct section, trigger explanation, outcome and arithmetic. |

For Guidepost, see `tests/nimble.integration.mjs` in the Guidepost checkout. Follow `begin`, `resume` and `verify` using the same revision. Assert decision order and the final state. Compare preview and result especially for nested actions.

## Run the right checks

Inspect current package scripts. Replace example test names and paths with the relevant cases. Confirm a filtered run actually executed the intended test.

- Nimble example — `node --test --test-name-pattern='Mountainheart automates' tests/berserker.test.mjs`. Use `npm test` for wider pack changes.
- Guidepost example — `node --test --test-name-pattern='Into the Fray' tests/nimble.integration.mjs`. Use `npm run test:nimble` for the integration suite. Its regular `npm test` covers web and CLI separately. Use `npm run check` for TypeScript.
- Rolemodel — run the affected engine tests and `npm test` when generic semantics changed.

Check the actual pack under test. Nimble helpers can load a cached local or sample pack. Guidepost's Nimble fixture defaults to the sibling distribution JSON. Use `NIMBLE_RULESET` to point it at a known fresh compiled JSON. For changes requiring regenerated packs, run `npm run import` for local or `ROLEMODEL_SAMPLE=1 npm run import` for sample from Nimble. Rebuilding a pack leaves existing characters' embedded rules unchanged.

Report the tests run and any gaps. For manual verification, give the minimum level, subclass and selections, starting state, exact action and prompt sequence, expected deltas and one negative control. Use a deterministic example where possible. Distinguish an automated fixture from a live UI test.
