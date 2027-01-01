---
name: nimble-class-review
description: Audit a Nimble 1e class in rolemodel-nimble-1e for automation coverage. Use for starting or resuming a class review, checking a feature against its rules, or identifying what remains to automate across subclasses, choices and epic boons.
---

# Nimble class review

Work from the Nimble checkout, often a sibling of rolemodel-spec and guidepost. For a review, report findings. Implement, deploy or commit only within the user's requested scope.

## Build the inventory

- Read the base progression in `rules/heroes/<class>.yaml` and each `<class>.<subclass>.yaml`. Verify subclass membership through the declarations. Follow milestones, grants, choice filters, repeated selections, replacement features and scaling through the highest level. Include class-specific and eligible shared epic boons from `rules/boons.yaml`.
- Trace each playable feature to its actual mechanics. Follow nested capabilities, protocol contributions, effects, event responses and shared actions. Count a feature once even if it has several execution paths. Track paths separately when they can fail independently.
- Compare against the available source rules and matching `locales/en/` overlays. Identify edition or errata uncertainties. If only pack text is available, say so. Keep interpretations separate from verified rules.
- For a resumed review, reconcile prior decisions with the current checkout and tests. Keep accepted table rulings closed unless new evidence affects them. Existing characters embed rules and may differ from the current pack.

## Evaluate each rule

Write down the trigger, who decides, what the engine can observe, costs, timing, result and reset. Distinguish a missing trigger from a missing effect. Confirm derived passives and choices actually activate for an eligible build.

Use `automation.coverage` as a clue. Check the current schema and runtime before recommending a label.

| Coverage | Meaning for review |
| --- | --- |
| `complete` | Everything in the stated resolver scope works. |
| `manual` | Deliberate table adjudication. Explain the player's responsibility. |
| `partial` | Some behaviour works. Identify each remaining clause and whether automation is feasible. |
| `none` | Descriptive only. Check for shared implementations before concluding anything is missing. |

Separate review completion from schema coverage. A rule can be reviewed and accepted with a manual remainder. For example, detecting an enemy entering reach may require a player, while removing a penalty can still be automated. Hidden enemy HP need not become a required player input.

## Verify and present

Find existing examples in `tests/helpers.mjs`, class tests and shared suites such as `tests/progression-rules.test.mjs`. Inspect tests by feature ID as well as name. Where useful, run focused checks on disposable characters. Compare locked and unlocked levels, chosen and unchosen options, depleted and refreshed resources, accepted and skipped offers, and preview against applied state. Report untested behaviour explicitly.

Lead with the outstanding items. For each, give the feature and unlock level, what works, the gap, evidence and recommended action. Group straightforward cases and prioritise shared mechanics. For an interactive review, take one unresolved decision at a time. Explain the recommended choice and player experience before asking. Keep a concise list of resolved and remaining items as the review progresses.

For a suspected engine limitation, describe the smallest missing operation and a concrete example for mechanic design. Avoid assuming a new primitive is necessary.
