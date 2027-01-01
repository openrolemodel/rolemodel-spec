---
name: nimble-feature-implementation
description: Implement or fix a specific Nimble 1e class feature, order, boon, passive or shared action in rolemodel-nimble-1e. Use for ruleset automation, English text, presentation and regression coverage once the intended behaviour is known. Leave broad class audits to nimble-class-review.
---

# Implement a Nimble feature

## Trace the player action

Work from the Nimble pack. Find the feature by ID and player-facing name in `rules/heroes/<class>[.<subclass>].yaml` and the matching `locales/en/` file. Check the relevant rules source and any interpretation already agreed with the user. If timing or costs are ambiguous, separate the ruling from the implementation.

Trace the progression milestone or choice through feature grants to the actual capability, protocol, contribution or shared action. Check sibling paths such as rest alternatives, free reactions and equipped item actions. Define who initiates it, what can be observed, when players decide, what changes on accept or skip and when it resets.

## Implement the smallest coherent change

Keep IDs stable for saved selections and homebrew. Follow local namespace and reference conventions. Edit source YAML and regenerate outputs only as needed. Keep game-specific policy in Nimble. If a rule appears to require a resolver or client change, first check existing primitives using `rolemodel-mechanic-design`.

| Situation | Implementation guidance |
| --- | --- |
| Passive or derived benefit | Grant it through the eligible feature. Derive conditional state from the source so it disappears correctly. Savage Awareness in `rules/heroes/berserker.redmist.yaml` grants a sense while Raging. |
| Limited use or optional interception | Share a single uses resource across manual and triggered paths. Check availability, resets and the event state. See Unbreakable in `rules/heroes/berserker.mountainheart.yaml` and LastWound in `rules/health.yaml`. |
| Modifying an existing action | Contribute to the relevant stage or protocol. Mountainous Tenacity modifies both Hit Dice recovery paths. Use bounded inputs and computed totals to avoid asking players to re-enter known values. |
| Free or repeated attacks | Inspect inherited activation costs in `rules/core.yaml`. Waive only the included cost. Preserve ammunition, attack counters and independent rolls unless the rule changes them. Distinguish an extra attack from reusing a stored result. |
| Movement or other source-specific allowances | Preserve provenance and separate units from cost. Use a retained grant for later spending. For an immediate completed leap, see Into the Fray and `consumeOnGain` in `rules/heroes/berserker.yaml`. |

For spatial triggers, hidden enemy information or other actors outside the resolver, automate the observable portion. Let the table confirm the rest. Declare coverage honestly on each definition. Use `manual` for deliberately table-resolved behaviour and `partial` for mixed coverage. Explain any remaining player responsibility.

## Check what the player sees

- Keep mechanical definitions and English rules overlays aligned. Make optional prompts explain the trigger, eligibility and cost. Avoid repeating the full rule in the trigger.
- Verify the feature appears in the intended section. Prefer an existing protocol or a declarative view in `rules/views.yaml`. Trace the granting class, choice or subclass when the action shares its feature's name.
- Check previews after each choice. Avoid showing an arbitrary default formula before a stat is selected. Make sure earlier Help, situational adjustments and held dice carry through to the result.
- Add focused regression coverage and run relevant checks using `nimble-feature-testing`. Report changed files, observed outcomes, remaining table decisions and whether the live system still uses older rules. Keep deployment, character migration and commits within the requested scope.
