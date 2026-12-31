# Authoring Rolemodel rules in YAML

## Complete files

[This standalone character](examples/yaml/ada.rolemodel.yaml) opens directly
in the app. You can edit the name, build, state and rules in the same file.
The header contains the document metadata. The character block holds the
instance data. Here is an excerpt.

```yaml
character example.character.ada:
  systemRef: example.system.core
$schema: urn:rolemodel:schema:character:0.2.0
rolemodelVersion: 0.2.0
character:
  identity:
    displayName: Ada
```

Use `.yaml` or `.yml` for YAML and `.json` for JSON. The CLI accepts either
as the base. Use `--format yaml` to write YAML. Output defaults to JSON.
Omit the module arguments for a format conversion.

```sh
npm run --silent compile -- --format yaml examples/valid/spellcaster.rolemodel.json examples/yaml/channel.yaml > mage.rolemodel.yaml
npm run --silent compile -- mage.rolemodel.yaml > mage.rolemodel.json
```

Complete documents accept qualified IDs, namespaces and explicit imports. Mark a formula explicitly, for example
`availability: =dusk.slots < dusk.capacity`. You can also write the full
expression mapping. See [portable encodings](SPEC.md#portable-encodings).
Conversion preserves data, including planned levels and current resources.
Alias declarations survive conversion. Comments, whitespace and the choice of short name may change.

In JavaScript, use `parseRolemodel(text, format)` and
`stringifyRolemodel(document, format)` from [documents.mjs](src/documents.mjs)
with `"json"` or `"yaml"`. Both paths apply the same validation.

## Nested declarations

A child declaration can use a short name. For example, this module works
with the minimal example. The grant refers to a later declaration.

```yaml
type example.Hero:
  sourceRef: example.source.core
  grants: [Wizard]
  type Wizard:
    grants: [Focus]
    feature Focus:
      name: Arcane Focus
```

Inside Wizard, `Focus` resolves to `example.Hero.Wizard.Focus`. From Hero,
use `Wizard.Focus`. Elsewhere use the full ID. These names also work inside
formulas. An inner declaration can shadow an outer one. Use the full ID
when you want the outer definition. Moving a local declaration changes its
ID, while translating its display name leaves the ID intact.

Child declarations may be written inline in the owning definition's body (as
above) or under an explicit `definitions:` mapping, but not both at the same
level. Arbitrary data maps such as lookup cases, presentation metadata and
extensions are never interpreted as declarations.

JSON modules use the same declaration keys. In complete JSON files, a nested
entry such as `"Focus": {"kind":"feature", "name":"Arcane Focus",
"automation":{"coverage":"complete"}}` derives its ID from the enclosing
definition. A nested definition inherits source attribution. Rules must
explicitly grant, equip or select it for it to affect play.

## Namespaces, public aliases and using

A file can set a default namespace. A block extends it. These two declarations
produce `addon.Hero.level1.Focus` and `addon.Hero.level1.Training`.

```yaml
namespace: addon.Hero
sourceRef: game.book
using:
  game.stat: [STR, DEX]
  game.event: event
  game.action: [Defend, Damage: TakeDamage]

namespace level1:
  resource Focus:
    initial: maximum
    maximum: =max(1, STR + DEX)
    resetsOn: [event.TurnStart]
  feature Training:
    grants: [Focus, Defend, TakeDamage]
```

A namespace adds a prefix and a lexical scope. It creates no definition,
provides no mechanics and changes no source attribution. Use nested
declarations (inline or under `definitions`) when a rule actually owns other
definitions.

The same imports in JSON look like this.

```json
{
  "namespace": "addon.Hero",
  "using": {
    "game.stat": ["STR", "DEX"],
    "game.event": "event",
    "game.action": ["Defend", {"Damage": "TakeDamage"}]
  }
}
```

- An array imports only the named members. `Defend` resolves to `game.action.Defend`.
- A one-entry mapping inside the array renames the source on the left.
  `TakeDamage` resolves to `game.action.Damage`.
- A scalar gives the namespace a local name. `event.TurnStart` resolves to
  `game.event.TurnStart`. Bare `TurnStart` remains unavailable.
- Exact casing is preserved everywhere with no automatic case conversion. By
  convention, namespaces and namespace shorthand use `lowerCamelCase`, while
  definitions use `PascalCase`.

### Public aliases

Standalone `alias` declarations publish alternative qualified names for
existing definitions (not namespaces):

```yaml
namespace: game.stat

value Strength:
  valueType: integer

alias STR: Strength
```

Public aliases are stored in `rules.publicAliases` and survive export so
other modules can import `STR` directly via `using`. References to a public
alias (including children such as `Fury.Maximum`) resolve to the canonical
definition ID during compilation. Circular aliases, conflicts with definition
IDs and aliases targeting namespaces are errors.

Imports may appear on files, namespace blocks or individual definitions.
A module's imports do not propagate to other modules. A package manifest
can supply shared bindings to its files. Inner scopes may shadow outer names.
An import list cannot introduce the same local name twice. Wildcards are
invalid. Package `imports` determine what gets loaded. `using` only binds names.

A complete document can place `namespace` and `using` alongside `document`
and `rules`, with blocks in `rules.definitions`. Names also work in formulas,
reference-keyed maps and character values. When exporting, the writer may
regroup imports or use qualified IDs. It preserves IDs and values, not source
layout. Existing expanded documents with an `aliases` table remain readable.

Input names in changes and outputs are automatic and bare. For example, the
Channel module exports `=min(amount, Will)` because it declares an input named
`amount`. Selection inputs also expose `spend.results`. A contribution's own
declared `input.id` also stays bare in `value` and `when` (compiling to
`rolemodel.context.operation.selection`).

Implicit Rolemodel runtime context uses a `$` prefix everywhere and compiles
1:1 to `rolemodel.context.*`: `$roll.<field>`, `$property.<name>`,
`$use.outputs.<name>`, `$item.<field>`, `$operation.<field>`, `$total` (the
sum of a `components` input in operation changes/outputs), `$characterLevel`,
`$attached`, and alias-aware roots `$active.<id>`, `$owner.active.<id>`,
`$owner.<id>`, `$linked.<id>`,
`$progressionLevel.<id>`, `$before.<id>` and `$after.<id>`. Because IDs and
aliases start with a letter, `$` references never collide with definitions.
`$owner.`, `$linked.`, `$progressionLevel.`, `$before.` and `$after.` also
work in identifier-keyed maps such as `costs:` and `gains:`.

Use `=$active.Training` to check the current subject and `=$owner.active.Training`
to check the owner of an item. Both accept aliases. The owner check is false on the root.

The reference builder marks generated equipment with the progression ID in
`extensions["org.openrolemodel.starting-track"]`. Changing the first track preserves
unmarked items, including older saves. The builder applies a unique available
cost-free link and then a unique attachment, skipping rolls, events and other
effects. Display placement does not control eligibility.

Protocol properties are identified by `(declaringProtocol, name)`. When two
unrelated protocols declare the same property name (even with identical
types), the definition that conforms to both must qualify them using the
protocol alias or ID — e.g. `Attack.distance` and `Blink.distance` in
`propertyRefs:`, `modify`, `confer`, `roll`, and `$property.Attack.distance`.
Diamond inheritance through a shared parent stays unambiguous, and rules
authored on a protocol itself resolve bare `$property.<name>` within that
protocol's scope.

Alias targets must be full IDs. A short name must start with a letter,
contain only letters, digits or underscores and be distinct from a qualified
ID or boolean keyword. For example, prefer `MaxHP` to `max_hp`, which already
matches the qualified ID syntax. No display name or free text is substituted.

A `choice` declaration can write `minimum`, `maximum` and `optionFilter`
directly at top level (`minimum` and `maximum` default to `1`), avoiding the
nested `choice:` block. A `query` defines a reusable filter over active
definitions that `optionFilter.exclude` and formulas (`count`, `contains`) can
reference:

```yaml
protocol SavageArsenalOption:
  appliesTo: feature

query SavageArsenal:
  name: Savage Arsenal
  conformsTo: SavageArsenalOption

choice ChooseSavageArsenal:
  name: Savage Arsenal
  optionFilter:
    conformsTo: SavageArsenalOption
    exclude: SavageArsenal
```

A `query` knows nothing about `choice`: it returns the sorted IDs of all
matching definitions (`scope: active` by default, or `scope: defined` to match
the whole ruleset). Both `query` and `choice.optionFilter` support:

- `kind`, `conformsTo` (list requires all listed protocols), `sourceRef`, and
  `activation` (each accepts a single value or a non-empty list)
- `where`, `category`, `within` (`self` scopes to the owning declaration)
- `tagsAll`, `tagsAny`, `tagsNone`
- `in` and `exclude` referencing other queries (cycles are rejected)
- Boolean combinators `allOf`, `anyOf`, and `not`

A choice's `exclude` omits matching options already active from direct grants
or other choices without disqualifying its own current pick.

Do not mix inline choice fields with `choice:` or `selection:` (or inline
query fields with `query:`) on the same declaration. A choice or query
filter also supports `within` to restrict matches to the direct child
definitions of a container (use `self` to scope to itself). When all child
definitions share one selectable kind and `optionFilter:` (plus `selection:`
on a choice) is omitted, it defaults to matching its own children:

```yaml
choice KeyStatIncrease:
  name: Key Stat Increase
  feature Str:
    name: STR
    modify: [{ targetValueRef: STR, phase: add, operation: add, priority: 10, value: 1 }]
  feature Dex:
    name: DEX
    modify: [{ targetValueRef: DEX, phase: add, operation: add, priority: 10, value: 1 }]
```

If a `choice` mixes child kinds (such as a `feature` and a helper `value`)
or contains non-selectable children without `optionFilter:`/`selection:`,
compilation fails with an error prompting for an explicit
`optionFilter: { kind: feature, within: self }`.

## Rule modules

A module supplies definitions for an existing Rolemodel document. The compiler
resolves names and translates formulas into the typed JSON expressions in
[the spec](SPEC.md). Only the compiled document is needed for play.

## Compile a module

Run `npm ci` in the Rolemodel checkout. From the repository root, run

```sh
npm run --silent compile -- examples/valid/spellcaster.rolemodel.json examples/yaml/channel.yaml > channel.rolemodel.json
```

Open the output in the SPA. The [example](examples/yaml/channel.yaml) adds
Channel directly to the existing Mage type and retains its other abilities.
Spend a slot with Flare first, then use Channel under Spell slots to restore it.
Use a separate output path so shell redirection cannot overwrite the base.
The CLI applies modules in argument order and validates after each one.
A failed compilation reports an error on stderr and exits with a nonzero status.

## Declarations and grants

Each declaration pairs a kind with a local name or a qualified ID.
The module may also specify `namespace`, `using`, `sourceRef` and `activation`.
Renaming a display label leaves the binding unchanged.

```yaml
sourceRef: dusk.source
activation: dusk.invoke
namespace: dusk

type Mage:
  grants: [Signal]

capability Signal:
  name: Signal
  costs:
    dusk.slots: 1
  availability: =dusk.will > 0
```

Any source supporting mechanics can grant a capability directly. Put the
grant on a system for a universal rule, a type for its instances, a feature
for characters with that feature or an effect for its duration. Equipment
is a type. To grant an operation on the item only when linked to its owner,
use a conditional grant.

```yaml
equipment dusk.sword:
  grants:
    - definitionRef: dusk.parry
      condition: =$linked.dusk.boundTo
```

The relationship and capability must exist in the assembled document.
Declaring a capability alone does not make it available.

Modules also support `modify:` and `confer:` shorthand lists alongside
`grants:` and `derive:`. Both resolve identifier references and `=` formulas
using the declaration's active aliases and deduplicate identical entries on
re-compilation.

```yaml
feature dusk.boost:
  modify:
    - targetValueRef: dusk.will
      phase: add
      operation: add
      priority: 10
      value: 2
  confer:
    - targetKind: capability
      matchProtocolRef: dusk.arcane
      protocolRef: dusk.empowered
      propertyRefs: { bonus: dusk.bonus }
```

Collection modifiers also support `removeAll` in `phase: collection` to
exclude all items present in a list or set. Resources backed by a
`valueType: set` current value track distinct strings (starting `empty`,
without `capacityPolicy`) and pair directly with `gains`/`costs`,
`contains(...)`, `count(...)`, and `removeAll`.

## Protocol-defined progressions

A system can define a relationship and a default rank calculation once.
This module assumes the base ruleset includes the source `game.book`.

```yaml
sourceRef: game.book
namespace: game
protocol Class:
  appliesTo: progression
protocol Subclass:
  appliesTo: progression
  properties:
    subclassOf: { type: reference, conformsTo: Class }
  rank: =subclassOf.rank
progression Warrior:
  conformsTo: [Class]
  milestones:
    - level: 3
      choiceRefs: [game.path]
choice game.path:
  selection:
    conformsTo: Subclass
    where: { subclassOf: Warrior }
```

A separate module can import the names it needs from the base. The author
can put the new progression in their own namespace.

```yaml
sourceRef: game.book
namespace: addon
using:
  game: [Subclass, Warrior]
progression Stormheart:
  conformsTo: [Subclass]
  subclassOf: Warrior
  milestones:
    - level: 3
      grants: [Thunder]
feature Thunder: {}
```

Once chosen, Stormheart gains Thunder at Warrior rank 3. Advancing
another class leaves that rank unchanged. A progression can override
the default with a formula like `rank: =floor(subclassOf.rank / 2)`.
With that formula Thunder unlocks at Warrior rank 6.

## Binding properties

Protocols can also require calculated values. For example, this module
uses the same property syntax for a fixed relationship and an integer
that other rules can modify.

```yaml
sourceRef: game.book
using:
  game: [Class, Warrior]
protocol game.trained:
  properties:
    trainedBy: { type: reference, conformsTo: Class }
    bonus: { type: value, valueType: integer }
value game.trainingBonus:
  valueType: integer
  default: 2
feature game.parry:
  conformsTo: [game.trained]
  trainedBy: Warrior
  bonus: game.trainingBonus
```

The explicit form is `propertyRefs: { trainedBy: Warrior, bonus: game.trainingBonus }`.
Use it when a property name overlaps a built-in field. Declare each binding
only once. An effect can adjust the bonus through a modifier. The Warrior
reference stays fixed during play.

## Protocol kind constraints

Protocols can optionally restrict which concrete definition kinds may conform
using `appliesTo`. Omit it when a contract spans multiple unrelated kinds.

```yaml
protocol Attack:
  appliesTo: capability
protocol MeleeAttack:
  conformsTo: [Attack] # inherits appliesTo: capability
protocol Named:
  appliesTo: [feature, effect]
```

Child protocols intersect their parents' allowed kinds. An empty intersection,
or excluding `progression` when defining `rank` or `capability` when defining
`onUse`, fails compilation. When a protocol already constrains the kind, choice
filters can omit `kind` and write just `conformsTo: Subclass`.

## Capabilities and resource operations

A capability sets its own `activation` (or uses the module default) to a
declared activation `protocol` — or a non-empty list of activation protocols
for OR semantics (for example `activation: [OneAction, Reaction]`). When a
system declares `activationProtocolRef`, every activation target must
transitively conform to that base protocol. Each candidate activation branch is
evaluated independently at execution time (applying the capability's explicit
`conformsTo` plus that one branch's `onUse`, `costs`, `gains`, `roll`, and
`mechanics`), while discovery filters (`activation:` in `query`/`optionFilter`)
match any candidate activation or its protocol ancestors. Sheet category
buckets for features, resources, types, and activations are declared as
`protocol` definitions with `presentation: { section: true, order: <int> }`
(`presentation.section` is valid only on protocols), allowing homebrew packs to
add new activations or sections without modifying `system`.
Write descriptive `trigger` text, `availability`, `costs`, `gains`,
`emits`, `roll` and `relationshipChange` directly on the declaration. The
compiler collects `inputs`, `changes`, `stages`, `outputs` and `resourceRef`
into a resource action.

- Input keys become input IDs. For a selection, the label defaults to the
  referenced resource's name. Set `name` to override it.
- When the inputs and changes reference exactly one distinct resource, it
  becomes the action's resource. Otherwise specify `resourceRef` explicitly.
- In changes and outputs, input names bind to the operation's local values.
  For a dice selection, `count(spend)` counts selected IDs and
  `sum(spend.results)` sums their stored faces.
- In `contributions` formulas, `$use.outputs.result` reads the invoked
  capability's declared output named `result`, and `$item.<field>` reads the
  current component item. A module can alias
  `rolemodel.context.operation.value` to a domain name for the incoming value,
  or write `$operation.value` directly.
- `derive` maps value references to formulas. `propertyRefs` publishes values
  on a capability. Naming a derived value lets other rules modify it.

## Resource shorthand

On a `resource` declaration, authors can write `initial`, `display`,
`capacityPolicy`, `dice`, `valueType`, `maximum`, `currentValueRef` and
`maximumValueRef` directly instead of repeating a nested `resource:` block and
hidden child values (do not combine flat fields with an explicit `resource:`
object).

- Omitting `currentValueRef` auto-synthesizes a hidden child `value Current`
  (`<id>.current`, defaulting to `list` when `dice` is set or `integer`
  otherwise; override with `valueType:`). Explicit `value Current` or
  `value Maximum` declarations always take precedence.
- Setting `initial: maximum` or `maximum:` (other than `false`)
  auto-synthesizes a hidden child `value Maximum` (`<id>.maximum`). A number or
  formula in `maximum:` also emits a `derive` rule for `Maximum`; `maximum: true`
  synthesizes the value without deriving it.
- `resetsOn: [event1, event2]` appends `{ eventRef, resourceRef: <self> }` to
  `on:` (deduplicated). For custom responses in `on:`, JSON and YAML accept
  `resourceRef: self`.

```yaml
feature game.backstab:
  grants: [Uses]
  contributions:
    - id: bonus
      protocolRef: game.attack
      stage: afterOutcome
      participation: automatic
      costs:
        $owner.Uses.Current: 1
      condition: =$owner.Uses.Current > 0
      bonus: 4
  definitions:
    resource Uses:
      name: Backstab uses
      initial: maximum
      maximum: 1
      display: inline
      resetsOn: [game.event.turn, game.event.rest]
```

## Contributions

Definitions hook into rolls and resource actions through a single
`contributions` list (replacing the removed `adjustments` field, roll
`timing` field, and object-form `capability.trigger`).

- Required fields: `id`, `stage`, and `participation` (`automatic`, `optional`,
  or `required`), plus exactly one target (`protocolRef` compatible with
  `capability`, or `actionRef` naming a capability).
- Optional shared fields: `name` (defaults to the defining entry's name),
  `description` (defaults to `presentation.summary` when `useRef` targets the
  enclosing definition), `group` (mutually exclusive choices; required when
  `participation` is `required`), `condition`, `costs`, and `useRef`.
- Set `useRef: self` in JSON or YAML to invoke the enclosing capability in the
  same transaction; it encodes/decodes to that definition's ID. Self-targeting
  entries are hidden when the enclosing capability is unavailable, while
  external `useRef` entries remain visible as unavailable.
- Resource-stage hooks include `value` and target a stage ID declared in
  `resourceAction.stages`. They may also set `when` (`$item.<field>` filter)
  and `input` (requires non-`automatic` participation).
- Roll-stage hooks omit `value` (and cannot use `when` or `input`) and target
  `beforeRoll`, `afterRoll`, or `afterOutcome`. They may set `adjustment` or
  `check` (`beforeRoll`), `dieOperations` (`afterRoll`), `bonus`, or
  `extraDice`.

A self-targeting resource-action hook invokes its own capability and reads
its output:

```yaml
capability game.shieldBlock:
  activation: game.reaction
  trigger: When you take damage
  inputs:
    spend: { type: selection, resourceRef: game.focus }
  changes:
    - { resourceRef: game.focus, operation: remove, inputId: spend }
  outputs:
    damageReduction: =sum(spend.results)
  using:
    rolemodel.context.operation: [Value: incomingDamage]
  contributions:
    - id: block
      actionRef: game.takeDamage
      stage: mitigate
      participation: optional
      useRef: self
      value: =incomingDamage - $use.outputs.damageReduction
```

A component-scoped resistance hook filters each item with `when`:

```yaml
feature game.stormWard:
  using:
    rolemodel.context.operation: [Value: incomingDamage]
  contributions:
    - id: lightningResistance
      name: Lightning Resistance
      actionRef: game.takeDamage
      stage: components
      participation: automatic
      when: '=$item.type == "Lightning"'
      value: =floor(incomingDamage / 2)
```

A roll hook uses `stage` (`beforeRoll`, `afterRoll`, or `afterOutcome`) with
`protocolRef` or `actionRef`:

```yaml
feature game.luckyBreak:
  contributions:
    - id: retry
      name: Try again
      protocolRef: game.challenge
      stage: afterRoll
      participation: optional
      dieOperations:
        - { operation: reroll, target: focus }
      costs:
        $owner.game.energy: 1
```

## Roll protocols

Rolling configuration lives on protocols with `roll:` (`property`,
`adjustmentProperty`, `groups`, `steps`, `adjustmentInput`, inline
`bindings`, `outcomes` and additive `onOutcome`) so capabilities compose
shared mechanics without separate roll-rule, plan or selection definitions.
Conforming to a roll protocol automatically makes a capability a roll
(matching `onUse:` and `rank:`). `roll:` is optional on a capability and only
needed for inline overrides (such as `label` or `onOutcome`). Protocols
declare their expected `property` (`dice` or `list`), `adjustmentProperty`
(`integer`), and any `$property.*` dependencies in `properties:`.

```yaml
protocol game.advantageRoll:
  appliesTo: capability
  roll:
    groups: [base]
    adjustmentInput: { negative: Disadvantage, neutral: Normal, positive: Advantage }
    steps:
      - { operation: addDice, group: base, count: =abs($roll.adjustment) }
      - { operation: drop, group: base, orderBy: result, count: =abs($roll.adjustment), condition: =$roll.adjustment > 0 }
      - { operation: drop, group: base, orderBy: result, descending: true, count: =abs($roll.adjustment), condition: =$roll.adjustment < 0 }
    bindings:
      - { id: primary, name: Primary, where: { group: base, kept: true }, orderBy: position, count: 1 }

protocol game.skillCheck:
  conformsTo: [game.advantageRoll]
  properties:
    dc: { type: value, valueType: integer }
    check: { type: value, valueType: list }
  roll:
    property: check
    outcomes:
      - { id: success, name: Success, when: "=$roll.primary.result != 1 && $roll.total >= $property.dc" }
      - { id: failure, name: Failure }

capability game.hide:
  conformsTo: [game.skillCheck]
  dc: game.hide.dc
  check: game.hide.check
  roll:
    onOutcome:
      success: { emits: [game.event.hidden] }

capability game.assess:
  conformsTo: [game.skillCheck]
  dc: game.assess.dc
  check: game.assess.check
```

Steps also support `operation: keep` with optional `condition` for roll-and-keep
pools, and bindings can omit `count` and add a `when` predicate (using
`$item.<field>`) for variable-size success pools:

```yaml
protocol game.rollAndKeep:
  appliesTo: capability
  roll:
    groups: [pool]
    steps:
      - { operation: addDice, group: pool, count: =2, condition: =$roll.adjustment <= 0 }
      - { operation: keep, group: pool, orderBy: result, count: 1, condition: =$roll.adjustment <= 0 }
      - { operation: keep, group: pool, orderBy: result, descending: true, count: 1, condition: =$roll.adjustment > 0 }
    bindings:
      - { id: chosen, where: { group: pool, kept: true }, orderBy: position, count: 1 }

protocol game.successPool:
  appliesTo: capability
  properties:
    target: { type: value, valueType: integer }
  roll:
    groups: [pool]
    bindings:
      - { id: hits, when: "=$item.kept && $item.result >= $property.target" }
    outcomes:
      - { id: success, name: Success, when: "=count($roll.hits.results) > 0" }
      - { id: failure, name: Failure }
```

## Formulas

Use a leading `=` in expression fields in JSON, YAML and rule modules.
The following two forms have identical meaning.

```json
{ "availability": "=dusk.slots < dusk.capacity" }
```

```yaml
availability: =dusk.slots < dusk.capacity
```

An unprefixed string such as `Slashing` is a literal. Write `==Slashing`
for the literal `=Slashing`. Numbers and booleans can be written directly.
Names, rules text and reference fields such as `resourceRef` stay unchanged.
For a conditional, use `=if(dusk.will > 2, "Heavy", "Light")`.
Only the selected branch is evaluated.

For a dice literal, write `<count>d<faces>` with an optional quoted label,
such as `=1d20`, `=2d4`, `=0d6`, or `'=1d10["Slashing"]'`. Dice literals
compose cleanly with operators like `=list(addDiceModifier(1d20, game.skill.Stealth))`.
Dice literals that carry an explicit `modifier` stay in structured form so
exports remain lossless.

For a lookup table, use `lookup(input, "key1": expr1, "key2": expr2)` with an
optional trailing default expression:

```yaml
game.grapple.dc: '=10 + lookup(game.grapple.stat, "STR": STR, "DEX": DEX, "INT": INT, "WIL": WIL)'
game.rank.label: '=lookup(rank, "1": "Novice", "2": "Adept", "Unknown")'
```

In YAML, single-quote formulas containing `: ` or double quotes (or use a
folded `>-` block scalar for multi-line lookups) so YAML does not treat `: `
as a mapping key.

Use numbers, booleans, references, parentheses, unary `-` and `!`, and the
following operators in descending precedence.

| Operators | Meaning |
| --- | --- |
| `* /` | Multiply and divide |
| `+ -` | Add and subtract |
| `< <= > >=` | Compare |
| `== !=` | Equality and inequality |
| `&&` | And |
| `\|\|` | Or |

Functions use the existing [expression operators](schema/expression.schema.json),
including `count`, `sum`, `min`, `max`, `floor`, `ceil`, `abs`, `contains` and `list`.
For example, `=count(spend) * max(0, STR + DEX)` uses two aliases and one input.
Use a simple alias for IDs containing hyphens to avoid subtraction. To
compare against a string, preserve its double quotes inside the YAML scalar,
as in `condition: '=mode == "active"'`. Formulas cannot execute scripts.

## Composition and validation

New definitions are added at the root. Existing definitions keep their
location in the tree. A capability declaration replaces the capability body
and its mechanics. Other declarations retain existing fields unless supplied,
append grants and add derivations. Duplicate derivations and kind changes
are errors. Conflicting document aliases are also errors.
The module format describes definitions only. Document identity, sources,
character state and pins come from the base.

For a build script, `compileModule(base, yaml, options)` in
[src/authoring.mjs](src/authoring.mjs) returns a validated copy. Pass
`aliases`, `activation` and `sourceRef` as options to supply bindings outside
the module. Pack builders can use `compileSource(source, { definitions, aliases })`
to obtain `definitions` and shared `aliases` before all dependencies exist. File-local `using` entries are consumed by the compiler.
`compileDefinitions` returns only the definition map. Validate the
assembled document with `validate` from [src/library.mjs](src/library.mjs).

## Packages and imports

A system or homebrew directory can declare a `rolemodel.yaml` manifest to
compose pure YAML files, prebuilt documents, and local or git-hosted imports
into a single portable `.rolemodel.json` or `.rolemodel.yaml` output:

```yaml
module: github.com/alice/starfarers-pirates
rolemodelVersion: "0.2.0"
document:
  id: alice.pirates.ruleset
  kind: ruleset
  systemRef: org.starfarers.system.core.v1
sources:
  alice.pirates.book:
    title: Starfarers Pirates Homebrew
    author: Alice
    version: 0.1.0
    license:
      id: CC-BY-4.0
      attribution: Starfarers Pirates by Alice (CC-BY-4.0).
imports:
  - github.com/openrolemodel/rolemodel-starfarers@v1.0-beta1
  - ./shared/nautical.yaml
sourceRef: alice.pirates.book
files:
  - rules/*.yaml
```

Manifest fields: `module`, `rolemodelVersion`, `base` (mutually exclusive with
`document`), `document`, `character` (only with non-ruleset `document`),
`sources`, `pins`, `using`, `sourceRef`, `activation`, `imports`, `files`
(paths or `*`/`**` globs in sorted order), and `replace`. The compiler never
executes build scripts.

Import specifiers:
- Remote: Go-style `host/owner/repo[/subpath]@<tag-or-sha>`. Branches, `HEAD`,
  omitted `@ref`, and URL schemes (`https://...`) are rejected.
- Local: relative (`./...`, `../...`) or absolute paths to package directories,
  complete `.rolemodel.json`/`.rolemodel.yaml` files, or YAML rule modules.

Fetching, locking, and local overrides:
- Remote packages are shallow-fetched with `git` into `~/.cache/rolemodel`
  (override with `ROLEMODEL_CACHE` or `--cache`). Pass `--offline` to forbid
  network calls.
- An optional `rolemodel.lock.yaml` beside the root `rolemodel.yaml` pins each
  remote import's resolved `commit` and SHA-256 `integrity` hash. Run with
  `--update-lock` to create or refresh it.
- Only the root package's `replace:` entries apply, with precedence
  `--replace` > gitignored `rolemodel.local.yaml` > `rolemodel.yaml`.
  `rolemodel.local.yaml` may also override `base:` for a local checkout.
- Conflicting module versions across the import graph fail unless resolved with
  `replace:` at the root.

```sh
npm run --silent compile -- --format yaml ./my-homebrew > homebrew.rolemodel.yaml
npm run --silent compile -- --offline --replace github.com/openrolemodel/rolemodel-starfarers=../rolemodel-starfarers ./my-homebrew > out.json
npm run --silent compile -- --update-lock ./my-homebrew > out.json
```

In JavaScript (Node only), import `compilePackage(target, options)` from
[src/packages.mjs](src/packages.mjs).

## Publishing a static release site

To publish a versioned, browser-installable archive (for GitHub Pages,
Cloudflare Pages, or any CORS-enabled static host), add an optional `site:`
block to `rolemodel.yaml`:

```yaml
site:
  title: Starfarers (1E)
  summary: Fast, tactical fantasy RPG rules pack for Rolemodel (1E).
  home: site.md
  url: https://example.github.io/my-pack/
  spaUrl: https://example.github.io/rolemodel/
```

Run `npm run --silent site -- --version v1.0-beta1 --out dist-site [--archive prev-site] [--notes notes.md] <target>`
to generate:

- `index.html` and `style.css` — landing page with optional Markdown (`site.home` / `--home`), latest downloads, copyable SPA link, version archive table, and license attribution.
- `index.json` — machine-readable catalog of archived versions, metadata, sources, and SHA-256 checksums.
- `<version>/ruleset.rolemodel.json`, `<version>/ruleset.rolemodel.yaml`, `<version>/manifest.json`, and `<version>/index.html` — immutable per-version artifacts.

Re-running with a new `--version` against the same `--out` (or `--archive`)
preserves prior versions; pass `--no-latest` to publish a maintenance patch
without changing `latest`.

In the Rolemodel SPA, installed systems are cached in **IndexedDB** (no
rulesets are baked into `app.js`). Players can install rules from:
- Featured catalog entries (e.g. a hosted rules pack).
- A published site URL (with version picker and SHA-256 integrity check).
- A direct HTTPS `.rolemodel.json` / `.rolemodel.yaml` URL.
- A minimal raw GitHub homebrew package (`github.com/owner/repo[/subpath]@<tag-or-sha>` with explicit `files:` — no CI or release site required).
- A local `.rolemodel.json` / `.rolemodel.yaml` file (or local path when running the standalone [Guidepost](https://guidepost.app/) app's local server).

### Localised contribution text

Under a definition's locale entry, use `contributions` keyed by contribution ID.
Each entry can override `name` and `description`. Costs, conditions and roll
stages stay in the rules module.
