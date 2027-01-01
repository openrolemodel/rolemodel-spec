---
name: rolemodel-mechanic-design
description: Design or generalise tabletop mechanics across Rolemodel, a system ruleset and Guidepost. Use when deciding whether existing YAML can express a rule, whether a reusable engine or presentation primitive is missing, or where to put new behaviour.
---

# Rolemodel mechanic design

Start with a concrete play sequence. Identify the actor, source, trigger, inputs, choices, cost, state before and after, events, interruption and reset. Mark information known only at the table. Describe the desired result on accept, skip and cancellation.

## Locate the smallest change

Check the current sibling checkouts. Read the relevant sections of `rolemodel-spec/SPEC.md`, the schemas, authoring expansion and resolver tests. Check an actual ruleset example and the corresponding Guidepost input or rendering path. Distinguish an authoring gap, missing resolver behaviour, stale embedded rules and a client display bug.

Prefer the first approach that expresses the rule correctly.

1. Compose existing definitions, protocols, formulas, events and views in the system ruleset.
2. Reuse or extend a shared system action where multiple features need the same calculation. Use existing imports or composition for demonstrated duplication. A separate library is optional. Authoring conveniences should compile into portable definitions.
3. If a capability is missing, describe the generic operation, its smallest contract and a second, materially different use. Keep game vocabulary and policy in system data. Avoid special cases keyed by class, feature ID or library in the resolver or Guidepost.

## Patterns worth checking

| Requirement | Existing mechanism and example |
| --- | --- |
| A grant with a source, rate and expiry | Resource `grantPolicy`, `grantOverride`, `consumeRef` and per-resource ledgers in `src/grants.mjs`. Into the Fray uses `consumeOnGain` to finish the new grant while preserving ordinary movement. |
| A free follow-up attack | Included activation costs on sub-actions or offers. Check ammunition, attack penalties, target count, independent rolls and eligibility when the parent spends the last action. |
| A multi-action ability | Inherited activation cost and continuation policy. Let the system specify sequential payment, interruption and concentration. Check partial payment and save/reload. |
| An optional response | Resource watches and event offers in `src/events.mjs`. Check which state the event observes. A compensating change can be too late if irreversible effects already fired. |
| Recovery modified by a feature | Staged resource actions, bounded inputs and protocol contributions. Mountainous Tenacity hooks into Hit Dice recovery for both rolled and fixed totals. |
| A conditional passive | A conditional grant, derived value or system-defined section. Savage Awareness exposes a sense while Raging. The table adjudicates visibility. |

Find these examples in `rolemodel-nimble-1e/rules/`, particularly `core.yaml`, `health.yaml` and `heroes/berserker*.yaml`. Treat them as examples, not universal rules.

## Review the design

- Can a different system express another policy using YAML alone? Can a client with no knowledge of the game collect the declared inputs and present the result? Check homebrew extension points and avoid requiring a bespoke renderer.
- For a new primitive, define defaults, precedence, validation, source attribution, event ordering and persistence. Consider older embedded character documents and pending operation replay. Identify migration needs without modifying live data.
- Verify a representative trace. Include relevant edge cases such as duplicate offers, unused grants, skipped decisions, cross-turn resets and earlier choices affecting roll previews. For an engine extension, include a non-game-specific or unrelated game example to test its generality.
- Lead with the recommendation and why. If alternatives are requested, compare them on the same criteria including authoring effort, portability, player friction and migration cost. Name affected layers and acceptance tests. Label proposed syntax clearly. Keep design work read-only unless implementation is requested.
