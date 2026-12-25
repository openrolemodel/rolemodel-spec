# rolemodel-spec

Rolemodel describes tabletop RPG rules, player characters and other instances
as portable JSON or YAML. A player can open a file, recalculate it and use it offline.
A rule author can publish an independent type, protocol or homebrew extension.
Rolemodel 0.2 composes rules with definition grants, protocol conformances,
derived values and modifiers. Open [the throwing example](examples/valid/throwing.rolemodel.json)
in the character app and toggle Throwing training in Edit character to see a
feature add or remove an action on the same hammer.
[Relationships](SPEC.md#relationships-and-capability-placement) let ordinary
capabilities link and unlink an instance. The current draft replaces
`attachedTo` and attachment controls with `links` and conditional grants.
[Resources and events](SPEC.md#resources-and-ownership) handle spending,
recovery and temporary effects. The application decides when to commit
a proposed transition.

This is a breaking revision. Use 0.2 files. The prototype keeps 0.2 saves
and imported systems in a separate browser library. It leaves previous
storage untouched and does not convert it.

Each rules source carries its own licence and attribution. Those apply to
the content attributed to that source. Rolemodel's specification, libraries
and interface are independent of the bundled ruleset.

## Try the character builder

Use Node 22.18+ or 24.2+ and run

```sh
npm ci
npm start
```

Open [the local SPA](http://127.0.0.1:4173). On **Choose a system**, use
**Load system** to import a Rolemodel ruleset, then choose **New character**.
You can also open a saved character directly with its embedded rules.

The app starts with no bundled system unless `ROLEMODEL_SYSTEM` points to
a ruleset. Optional packs under `systems/` can supply a ruleset at startup.
Each pack documents its setup, licensing and tests in its README.

The guided editor uses the system's creation steps. Files without a creation
profile use an inferred editor. Saved characters live in the current browser.

- **Systems** returns to the selector. **Resume builder** returns to an
  unfinished draft. Starting another character replaces the draft.
- **Export JSON** and **Export YAML** on a system card save the system independently. **Remove** forgets a
  browser import. Saved characters retain their embedded rules.
- **Open file** accepts JSON or YAML for a character, instance, template or ruleset. Opening
  a template creates a fresh instance. A character with a creation profile
  can supply the system for **New character**.
- **View JSON** shows the full working character, just its instance inputs,
  the rules, or the current resolver projection. Use **Copy JSON** to copy the
  selected view. Drafts may be incomplete until the wizard finishes.
- **Export JSON** and **Export YAML** on a character include the embedded rules and alternative choices for
  offline editing. A full export includes the local catalogue, so
  check its contents before sharing. Browser storage is limited.

The [authoring fields](SPEC.md#character-creation-and-presentation) supply
labels, grouping, controls and their bindings. The SPA supplies layout,
navigation, optional artwork and accessible controls. It runs no scripts
from a ruleset. To try a change, edit an exported ruleset and reopen it.

## JSON and YAML

Open [Ada in YAML](examples/yaml/ada.rolemodel.yaml) or [the same character in JSON](examples/valid/minimal.rolemodel.json).
Both files work offline. JSON and YAML use the same [formulas](AUTHORING.md#formulas)
in calculation fields, for example `"=dusk.will + 1"`. Start a literal with
`==` to preserve an initial equals sign in those fields.

Declare [namespaces, public aliases and imports](AUTHORING.md#namespaces-public-aliases-and-using) in either format to use short names in
references and formulas. The editor retains these declarations on export.

Convert a complete document in either direction with the same command.

```sh
npm run --silent compile -- --format yaml examples/valid/minimal.rolemodel.json > ada.rolemodel.yaml
npm run --silent compile -- --format json ada.rolemodel.yaml > ada.rolemodel.json
```

## Author rules in YAML

Write [YAML declarations and formulas](AUTHORING.md) and compile them into
portable JSON. This example grants a new capability directly to a mage.

```sh
npm run --silent compile -- examples/valid/spellcaster.rolemodel.json examples/yaml/channel.yaml > channel.rolemodel.json
```

Open the resulting file in the SPA. The player needs only that JSON file.

## Model and implementation

- [SPEC.md](SPEC.md) defines the JSON model, composition and evaluation.
- [PROTOCOL.md](PROTOCOL.md) describes optional HTTPS exchange.
- [src/resolver.mjs](src/resolver.mjs) resolves a subject, instantiates a template
  and returns proposals. [src/library.mjs](src/library.mjs) validates and composes
  local documents. No resolution step uses the network.
- [examples/pkl](examples/pkl) is an authoring trial. The NPC template and
  supplement render to ordinary JSON and need no Pkl runtime at play time.

## Advancement planning

The attained level and the advancement plan are separate. A level 1 character
may preselect a level 3 subclass and level 4 stat increase. A resolver can
project that plan to level 4 or back to level 1 without deleting either choice.

For systems with progression tracks, **Plan a level** saves future choices.
**Level up** confirms the next level. A conflicting pin stays in the plan
with a warning until the player revises it. See the
[sparse plan](examples/valid/sparse-plan.rolemodel.json) for an example.

## Portable rule ownership

Definitions form an ownership tree. A class carries its class-specific values,
resources, features, choices, capabilities, and subclasses in its own nested
`definitions` map. Subclasses can own another nested map. Shared system values
remain with the system definition.

Nested definitions keep globally stable IDs and do not activate merely because
they are present. This lets a tool copy one class object with all of its rules
while the resolver still activates features through level milestones and
recorded choices.

## Repository layout

- [`SPEC.md`](SPEC.md) is the normative format and resolver contract.
- [`schema/`](schema/) contains JSON Schema Draft 2020-12 schemas.
- [`examples/valid/`](examples/valid/) contains canonical character files.
- [`examples/invalid/`](examples/invalid/) contains rejected fixtures.
- [`examples/conformance/`](examples/conformance/) contains expected resolver
  results at selected levels.
- `systems/` contains optional packs that can live in separate repositories.

## Minimal document

```json
{
  "$schema": "urn:rolemodel:schema:character:0.2.0",
  "rolemodelVersion": "0.2.0",
  "document": {
    "id": "example.character.ada",
    "kind": "character",
    "systemRef": "example.system.core"
  },
  "character": {
    "identity": { "displayName": "Ada" },
    "baseValues": {},
    "build": {
      "origins": [],
      "advancement": {
        "attainedLevel": 0,
        "steps": [],
        "selections": []
      },
      "instances": {}
    },
    "state": { "values": {} }
  },
  "rules": {
    "sources": {
      "example.source.core": {
        "id": "example.source.core",
        "title": "Example rules",
        "author": "Example Author",
        "version": "1",
        "license": {
          "id": "CC0-1.0",
          "attribution": "Released under CC0 1.0."
        }
      }
    },
    "definitions": {
      "example.system.core": {
        "id": "example.system.core",
        "kind": "system",
        "name": "Example",
        "sourceRef": "example.source.core",
        "automation": { "coverage": "complete" }
      }
    }
  }
}
```

## Validation

- `npm test` checks schemas, positive and negative fixtures, actual level
  projections, ruleset composition, transitions, mocked HTTP and builder output.
- Browser SPA and Playwright checks live in the sibling `guidepost` repository
  ([guidepost.app](https://guidepost.app/)).
- `npm run test:pkl` requires the Pkl CLI and compares both rendered documents
  with the checked-in examples. To regenerate, run
  `node scripts/pkl-trial.mjs --write`.

The minimal example intentionally includes a stale cache to test invalidation.

## License

Copyright 2026 David Peterson. Licensed under the [Apache License 2.0](LICENSE).
