# Rolemodel 0.2 specification

## Status

This document defines Rolemodel 0.2. The key words MUST, MUST NOT, SHOULD,
SHOULD NOT, and MAY are normative requirements.

Rolemodel is an open, system-independent model for tabletop RPG rules and
instances. This draft defines a portable JSON encoding and a deterministic
resolver. Distribution, authoring tools and presentation are separate concerns.
A conforming portable file MUST be usable without a network connection, an
authoring runtime or installed rule books.

Resolution reads inputs, current state and optional context. It can propose
changes to state. Applications decide whether to apply them. Combat sequencing,
target selection, dice rolling, action execution, clocks and event replay belong
to the host. See [the optional transport profile](PROTOCOL.md).

## Conformance

A Rolemodel document conforms to version 0.2 when it:

1. Is UTF-8 JSON and validates against `schema/rolemodel.schema.json`.
2. Passes the semantic rules in this specification.
3. Uses only the core expression operators and mechanics defined here for
   values that claim standard resolver support.
4. Contains every source and definition referenced by the character, its
   current state, and its planned selections.

A conforming resolver MUST implement the resolution sequence in this document.
It MAY decline to resolve a structurally valid document after returning a
specific diagnostic.

## Document structure

The root object contains:

- `$schema`, fixed to `urn:rolemodel:schema:character:0.2.0`.
- `rolemodelVersion`, fixed to `0.2.0`.
- `document`, which identifies the record and its game system.
- `character`, the instance payload used by characters, instances and templates.
  Rulesets omit this field and `resolved`.
- `rules`, which embeds sources and definitions.
- `resolved`, an optional list of disposable calculation caches.
- `extensions`, optional namespaced data.

Unknown properties are forbidden in core objects. Extension keys MUST use a
reverse-DNS name such as `com.example.campaign`. Extensions MUST NOT alter a
standard calculated value. A resolver may ignore extensions.

### Identifiers

Definition and value identifiers are readable namespaced strings. They begin
with an ASCII letter and contain at least one dot, underscore, or hyphen
separator. Examples include `example.class.scout` and
`dnd.srd52.value.proficiencyBonus`.

Identifiers are opaque. Consumers MUST compare them exactly and MUST NOT infer
rules from their spelling.

Objects held in an identifier-keyed map MUST repeat that identifier in their
`id` property. The map key and property MUST match.

## Composition

`document.kind` selects the document's use. The original schema URN and
`character` payload key remain stable for all four forms.

| Kind | Meaning |
| --- | --- |
| `ruleset` | A library of independently versioned definitions and sources. |
| `template` | Initial values, state, choices and owned objects for a reusable build. |
| `instance` | One independently identified entity, with optional advancement. |
| `character` | An instance intended for a player character editor. |

A **type** contributes named mechanics and explicit conformances. A **protocol**
specifies requirements and can supply reusable grants, derivations, modifiers
and capabilities. `conformsTo` is a list of protocol IDs. Matching property
names alone never imply conformance. Protocols can compose other protocols.
A **definition** is a reusable rule or declaration. An **instance** is a
particular entity with its own identity, choices and mutable state.

The root system and `character.build.typeRefs` are activation roots. Types on
the same subject contribute together. The optional `requiresRefs` contract
checks values against the combined result and other definitions against the
active set. A missing requirement MUST produce a diagnostic and MUST NOT be
reported as a satisfied protocol. Authors SHOULD keep these contracts acyclic.
Activation cycles without a stable result MUST fail resolution.

An `extension` has an `extendsRef` target. Its mechanics and conformances
participate only when the extension is enabled and its target is active.
Third parties can publish extensions, options matching existing choice filters,
and replacements without editing the base definitions. Homebrew uses the same
format and attribution rules as other sources. A consumer composing rulesets
MUST reject incompatible systems, disagreeing pins and distinct definitions
with the same ID. Including a supplement does not by itself enable its rules.

When instantiating a template, assign a fresh document ID and fresh child IDs,
remap internal attachment links, deep-copy decisions and state, and discard
caches. Preserve exact rule references. The copy can evolve independently.

## Instance payload

### Identity

`character.identity` contains presentation data. Only `displayName` is
required. Identity fields do not participate in standard calculations.

### Base values

`character.baseValues` maps value-definition IDs to literal values. A base
value records the value before advancement features and temporary state alter
it. For example, a level 4 ability increase is a planned selection or mechanic,
not a rewritten starting score.

A base assignment MUST match the referenced value definition's type and
constraints.

### Origins

`character.build.origins` records definitions applied before level
progression. A slot identifies its system meaning, such as ancestry or
background. Each referenced definition MUST be embedded and active unless an
explicit override replaces it.

### Advancement plan

An instance MAY have one persistent advancement plan. Omission means there
are no levels, progression tracks or selections. The default numeric projection
in that case is zero. Templates for ordinary NPCs can omit advancement entirely.

`attainedLevel` is the character's real level. It does not limit how far the
plan may extend. `steps` records the intended class or other progression track
for each planned character level.

Each step MUST give a unique, strictly increasing character `level` and a
`progressionRef` identifying a progression definition. Every attained level
from 1 through `attainedLevel` MUST have a step. Future steps MAY have gaps.
An omitted level means undecided. Consumers MUST preserve subsequent level
numbers when a gap is inserted or filled.

An optional positive `progressionLevel` pins the intended rank within that
track. For example, a level 3 character can reserve Foo 1 at character
level 5 and decide what to take at level 4 later.

```json
{
  "attainedLevel": 3,
  "steps": [
    { "level": 1, "progressionRef": "game.bar" },
    { "level": 2, "progressionRef": "game.bar" },
    { "level": 3, "progressionRef": "game.bar" },
    { "level": 5, "progressionRef": "game.foo", "progressionLevel": 1 }
  ],
  "selections": []
}
```

Process steps in character-level order. The expected rank is one plus the
number of accepted earlier steps on that track. An unpinned step takes that
rank. When a pin disagrees, validation and resolution MUST issue a warning
(`advancement.rankConflict`), preserve the step and its decisions, and continue.
Do not increment the track, expose recorded values or grant mechanics for that
step. Re-evaluate pins whenever the plan changes. In the example, choosing
Foo 1 at level 4 leaves level 5 pinned to Foo 1 until the player revises a
choice. Choosing Bar at level 4 instead restores the original level 5 plan.

Any projection from zero through the highest recorded character level is
valid, including a gap. For each omitted range through the requested level,
emit `advancement.gap` and report a partial preview. Use the requested level
for `rolemodel.context.characterLevel` but do not infer any track, grants,
rolls or choices for a missing step. Track milestones, including subclass
choices, use accepted track ranks. The default projection stays at the
attained level. Editing a plan or viewing a projection MUST NOT advance it.

`recordedValues` stores decisions that must reproduce the same character, such
as a rolled hit-point value. Recorded values remain attached to their step when
the character is projected to another level.

A progression MAY define a `track`. Its `startingValues`, `preferred` value IDs
and `instances` type IDs supply initial values, array assignment order and
owned instances for the first character level. Editors materialize these as
ordinary character data once. Repeated type IDs create distinct instances.
Resolution MUST NOT reapply starting defaults.

Each `track.inputs` entry has a unique ID, label, optional help, and one of
two bindings. For each accepted step after character level one through the
projection, read `step.inputs` by that ID.

- With `targetRef`, add the recorded integer to this numeric value. Optional
  `minimum` and `maximum` bounds are inclusive.
- With `targets`, the recorded value MUST be one of the listed numeric value
  IDs. Add one to the chosen target.

These are additive modifiers at priority 10 owned by the progression. Missing
inputs contribute nothing. An editor can leave them pending when planning.
A definition with `progressionRef` uses the referenced track's accepted rank
for its own milestones while active. This models a subclass selected by an
option without spending a second advancement step.

### Planned selections

Selections are independent of `attainedLevel`. A selection identifies one
stable choice definition and zero or more selected option definitions.

A choice opportunity MUST have its own ID. Repeated opportunities at different
levels MUST use different IDs.

Alongside plan-wide selections, a pinned step MAY carry `selections` for
choices listed in its rank's `choiceRefs`. Validate their references even if
the pin conflicts. Combine only accepted steps' selections with plan-wide
selections. Each choice ID MUST occur at most once in this combined list.
This preserves separate decisions if two steps end up pinned to the same rank.

A resolver classifies each selection as:

- `active` when the projected build grants the choice and its selection is
  valid.
- `future` when a later step in the current plan grants it.
- `inapplicable` when no step in the current plan grants it.
- `invalid` when references, cardinality, or option filters do not match.

Changing level or editing the plan MUST NOT delete selections. Invalid and
inapplicable selections remain in the document and contribute no mechanics.

### Overrides

An override pairs a target definition with a replacement definition. The
replacement MUST declare the same target in its `replaces` property. Both
definitions MUST be embedded.

Explicit choices live in `build.overrides` or the original
`build.advancement.overrides`. A target can have at most one explicit choice.
Replacement chains and cycles are invalid. If multiple enabled root definitions
replace the same calculation, the resolver MUST request an explicit choice,
withhold the disputed values and propagate unresolved dependencies. Other
values remain available. Multiple effective derivations likewise produce an
error for the affected calculation. File order MUST NOT decide a conflict.

### Instances and state

`character.build.instances` stores character-owned objects such as equipment.
Each map key identifies a child. Its `definitionRef` and optional `typeRefs`
compose the child. A child can supply its own `values`, `state`, `effects` and `capacities`.
Children can be resolved separately by ID. Each instance has independent state
even when two children share a definition.

### Relationships and capability placement

A child MAY store a `links` map. Each key identifies a `relationship`
definition and each value identifies one target, either another child or
the document root. Missing keys mean no link. Self-links and unknown targets
are invalid. Multiple relationships on the same instance are independent.

A relationship's `relationship` contract MAY specify:

- `attachment` activates the source's `onAttach` contributions on the target
  and qualifies it for attached modifiers and grants. Defaults to false.
  A source's contributions activate once per target even with multiple
  attachment links. A source definition's optional `targetProtocol` gates
  its `onAttach` list.
- `targetProtocolRef` requires the target to satisfy a protocol.
- `capacityRef` points to an integer value on the target. Each incoming
  link sharing that capacity consumes one unit or the non-negative integer
  specified by `unitsRef` on its source. Both values include modifiers.
  Unresolved or insufficient capacity blocks a new link. Report existing
  violations without removing links or preventing unlinking.

A capability MAY propose a single `relationshipChange` between the acting
child and its owner. The following fragment can be granted by a protocol.

```json
{
  "presentation": { "placement": "source" },
  "capability": {
    "activation": "demo.actions",
    "relationshipChange": {
      "operation": "link",
      "relationshipRef": "demo.wieldedBy"
    }
  }
}
```

`link` requires an empty slot and a compatible owner. `unlink` requires
the same relationship to point to the owner. Use conditional grants to
choose which operations exist and `availability` to restrict them further.
The proposed link and resource writes take effect together in the private
projection before emitted events run. The host commits or discards the whole
proposal. Recheck link eligibility before committing.

The root projection exposes every owned subject under `instances`, keyed
by instance ID. Capabilities normally appear in their activation group.
`presentation.placement: "source"` suggests showing a control beside the
instance instead. Identify each operation by subject and capability ID.
A projected owner also makes these operations previews. See the
[throwing example](examples/valid/throwing.rolemodel.json).

A child can list `sharedValues` to use named values from the root's state.
These MUST exist on the root and MUST NOT also be stored locally. Proposed
writes to those keys go to the root. Other writes go to the acting instance.

`character.state.values` stores mutable character values such as current hit
points or remaining resources. State can remain present while its definition
is inactive at a lower projection. Resolvers MUST treat that state as dormant
and MUST NOT delete it.

A projection uses the effective capacity policy without rewriting stored state.

## Embedded rules

### Sources

Every definition has an effective source. A source records a title, version,
publisher or author, and license attribution. Published and homebrew content
use the same shape. A source's `license` describes the content attributed to
that source. It does not specify a licence for the Rolemodel specification,
the resolver, an application displaying the content or other sources in the
same file. A system's `creation.attribution` is a display notice for its
rules pack.

A root definition MUST declare `sourceRef`. A nested definition MAY omit it and
inherits the nearest ancestor's effective source. An explicit child source
overrides that inheritance for the child and its descendants.

The embedded bundle is a selected dependency closure. It contains the
definitions required by the build and selected future choices. It need not
contain unselected options or a full rules catalog.

### Definitions

All definitions contain an ID, kind, name, effective source, and automation
declaration. Core kinds are:

- `system`
- `type`, `protocol`, `relationship`, `extension`, `effect`, `event` and `resource`
- `value`
- `progression`
- `option`
- `choice`
- `feature`
- `capability`

System concepts such as class, subclass, ancestry, feat, or playbook are
represented by these core kinds plus a namespaced `category` and tags. A class
is normally a progression. A subclass or ancestry is normally an option.

### Character creation and presentation

A system MAY include a declarative `creation` profile. It can specify initial
`typeRefs`, attribution, progression help and an ordered list of `steps`. Each
step has a title, optional heading and help, and an ordered list of fields.
Each field has a kind, optional label and help, and the bindings below.
An editor MAY infer controls when these hints are absent. The system's
definitions remain the authority for calculations and available decisions.

| Field kind | Binding |
| --- | --- |
| `identity` | Edit the instance's identity. |
| `types` | Select type IDs for `build.typeRefs`. |
| `progression` | Select the first track and show available advancement tracks. |
| `origin` | Select one definition from `refs` for the named `slot`. |
| `values` | Edit typed base values, respecting defaults. |
| `array` | Assign one named array of integers to the integer values in `refs`. Each array has one entry per reference. Swaps preserve its multiset. |
| `allocation` | Distribute exactly `points` among the integer values in `refs`. |
| `choice` | Bind `choiceRef` to a granted decision. Placing a field cannot grant it. |
| `instances` | Add or remove owned instances of the listed types. |

For types, progression, values and instances, `refs` can narrow the available
definitions. An editor can infer candidates from definition kinds and active
rules when omitted. The prototype uses `constraints.options` for enum labels
and values and numeric `minimum` and `maximum` for input controls.

Any definition MAY carry `presentation` hints. `group` and `order` arrange
values, `prominent` highlights scores and `hidden` suppresses inferred display.
`shortName`, `summary` and the text pairs in `facts` describe a definition.
The optional `accent` is a six-digit RGB colour such as `#316488`.
The optional `icon` is a symbolic name for a local illustration. Consumers
may ignore unknown names. Treat this field as text, never as a URL or markup.
These hints MUST NOT change resolution. Treat labels and descriptions as
untrusted text. No script, HTML, hosted asset or specific icon is required.
See the [example creation profile](tests/fixtures/starfarers.rolemodel.json).

### Definition ownership

A definition MAY contain a `definitions` map. This creates a portable ownership
tree without changing reference semantics.

Class-specific values, resources, features, choices, capabilities, and
subclasses SHOULD be nested beneath that class's progression definition. A
subclass SHOULD contain its own subclass-specific definitions in the same way.
Shared concepts such as ability scores or universal conditions SHOULD remain
beneath the system definition or another shared parent.

Nested IDs remain globally unique within the document. References always use
the full ID, so moving a definition into or out of a parent does not change its
identity. A resolver MUST recursively index the complete tree and reject an ID
that occurs more than once.

Nesting does not grant or activate a definition. Milestones, choices, grants,
origins, and instances control activation exactly as they do for root
definitions. A consumer can therefore copy one class object with all of its
owned mechanics while keeping activation level-aware.

A copied parent may still reference shared system definitions. Those external
dependencies MUST be present in the receiving document's embedded closure.

Requirements are boolean expressions. A definition whose requirement is false
does not become active.

### Automation coverage

Every definition declares one of:

- `none`, when the definition is descriptive only.
- `partial`, when the resolver covers only part of the rules text.
- `complete`, when the character resolver covers everything within its stated
  boundary.

Definitions with `none` or `partial` coverage SHOULD list unsupported behavior.
A resolver MUST preserve their rules text and return a diagnostic when the
unsupported behavior matters to the requested projection.

Coverage describes character resolution only. A capability can be complete
for availability and cost even though Rolemodel does not execute it.

## Values and expressions

### Value types

Core types are boolean, integer, number, string, enum, symbolic dice,
reference, list, set, and quantity.

Integers MUST remain between `-9007199254740991` and `9007199254740991`.
Numbers use finite IEEE 754 binary64 behavior. NaN and infinity are forbidden.
Resolvers MUST use explicit `floor` or `ceil` expressions when a rule requires
rounding.

A dice value contains a count, face count, and optional integer modifier and label.
The label identifies a component in system terminology. The value is
symbolic. A character resolver MUST NOT roll it.

A quantity combines a finite number with a namespaced unit ID. Conversion
requires explicit system mechanics.

### Expression nodes

Expressions are tagged JSON objects:

- `literal` contains a typed literal.
- `reference` names a value definition.
- `operator` applies one core operator to its arguments.
- `conditional` selects `whenTrue` or `whenFalse` from a boolean condition.
- `lookup` selects an expression by the string form of its input.

Core operators are arithmetic, minimum, maximum, sum, count, floor, ceiling,
comparison, boolean logic, and collection membership. Their spellings are
enumerated in `schema/expression.schema.json`. `addDiceModifier` takes dice and
an integer and returns the same dice with that amount added to the modifier.
`list` builds an ordered list from one or more scalar arguments. For example,
a system can derive a list of dice and append another component by modifier.

The expression dependency graph MUST be acyclic. Every reference MUST resolve
to a value definition or a character value allowed in the current evaluation
context. Operand and result types MUST agree with the operator.

Resolvers expose these read-only context values without embedded definitions:

- `rolemodel.context.linked.<relationship-id>`, true when the named link points to the root.
- `rolemodel.context.attached`, true for a direct attachment to the root.
- `rolemodel.context.owner.<value-id>`, the root's projected value visible
  to an owned child. A missing or unresolved value stays unresolved.
- `rolemodel.context.characterLevel`, equal to the projection level.
- `rolemodel.context.progressionLevel.<progression-id>`, equal to the projected
  level in that progression track.
- Any recorded value on a reached advancement step, addressed by its map key.

Recorded values on later steps are unavailable. A conditional expression
evaluates only the selected branch, so it may safely guard a later value.

Division by zero, a missing lookup case without a default, and an incompatible
operand produce resolution errors.

## Mechanics

Rolemodel 0.2 defines four mechanics.

- `grant` activates another definition.
- `confer` grants a protocol to matching active definitions.
- `derive` supplies a value expression.
- `modify` alters a value.

Definitions MAY also grant definitions and choices through progression
milestones.

### Effective conformances

A `confer` mechanic supplies `protocolRef` to a specific `targetRef` or
to all active definitions of a `targetKind`. Specify exactly one. The optional
`matchProtocolRef` filters the target by effective conformance.
`sourceProtocolRef` filters the subject's active source definitions, so
a rule can select attacks from axes without making attacks conform to Axe.

```json
{
  "kind": "confer",
  "scope": "owned",
  "targetKind": "type",
  "matchProtocolRef": "demo.melee",
  "protocolRef": "demo.throwable",
  "propertyRefs": { "range": "demo.range" }
}
```

The optional `condition` is evaluated on the granting subject. Scope defaults
to `local` (that subject). On the root, `owned` selects each child instance
and `attached` selects only children linked directly to the root. To affect a
single item, use a local grant on an attached effect's `onAttach` contribution.
Property references resolve on the receiving subject. A grant must supply
any required keys absent from its target. Missing or unresolved bindings
exclude the grant. Incompatible bindings for the same target and key
exclude the conflicting grants and produce a diagnostic. Declared properties
remain intact. Bindings reference ordinary values and do not copy them.

Enabled extensions contribute their protocols to the active extended
definition, including on owned instances. Additional types and attached
contributions on a child also supply their protocols to its primary definition.
Resolve declared, inherited and granted conformances together with activation
until stable. An unstable cycle is an error. Each protocol supplies its
mechanics once per subject even with multiple providers. Selectors and
capability grants use the effective conformances of each target.
Removing a provider leaves other grants intact. Never rewrite the type.

The projection's `conformances[targetId][protocolId]` lists supplying
definition IDs, sorted and deduplicated. Its `propertyRefs` contains the
merged bindings for targets with added properties. The root also exposes
`instances[childId].conformances` for each child, including unequipped items.
See [the throwing example](examples/valid/throwing.rolemodel.json).

### Derived values

A derived value has one effective base source. That source is, in order:

1. A character base assignment.
2. One active `derive` mechanic.
3. The value definition's default.

Multiple active derive mechanics for the same value are an error unless an
override removes all but one.

### Choices for one use

An enum value MAY declare `selectFromRef` naming a list or set of string
options. Read the collection after modifiers and preserve the first occurrence
of each option. Use the normal base value if allowed, otherwise the first
option. A host can supply a choice through
`rolemodel.context.input.<subject-id>.<value-id>` for a single projection.
An empty collection, non-string option, invalid input or invalid final
value leaves the calculation unresolved. Replacements on the enum itself
fix the result to one allowed value.

When a capability publishes this value, its projected property includes
`inputRef` and `options`. Hosts can offer the choices when more than one
remains, then re-resolve the subject with the supplied input before
displaying calculations, rolling or proposing the action. Do not persist
a per-use choice in the character.

### Modifiers

A modifier names a target value, operation, phase, priority, expression,
optional condition, and optional stacking policy.

Phases run in this order:

1. `replace`, using `set`.
2. `add`, using `add`.
3. `multiply`, using `multiply`.
4. `bounds`, using `minimum` or `maximum`.
5. `collection`, using `append`, `appendAll` or `remove`.

An operation used in the wrong phase is invalid. Within a phase, modifiers run
by ascending priority and then source definition ID.

Modifiers with the same stacking key resolve before application:

- `all` keeps every modifier.
- `highest` keeps the greatest evaluated numeric value.
- `lowest` keeps the least evaluated numeric value.
- `one` keeps the modifier with the highest priority, breaking ties by source
  definition ID.

Modifiers without a stacking key all apply. Ties for highest or lowest break by
source definition ID.

Level upgrades MUST modify stable values. They MUST NOT patch arbitrary JSON
paths inside another definition.

### Choices

A choice defines minimum and maximum cardinality plus an option filter. The
filter may constrain kind, category, and required tags. The selected dependency
closure only needs to include chosen options.

Eligible options must match the filter and meet their requirements. Choices
with the same optional `distinctGroup` cannot reuse an option ID across active
opportunities. If a selection is invalid, none of its options become active
through that choice. The reference resolver exposes active `decisions` with
eligible and selected IDs and cardinality for use by editors.

### System-defined mechanical types

A system MAY declare an ordered `mechanicTypes` array. Each entry has a unique
`id` within that system, a display `name`, and a `kind` selecting one of four
contracts understood by this revision. A `capability` exposes an activation,
a `feature` contributes ongoing rules, a `resource` describes a tracked
pool and a `type` can classify owned instances. The system chooses its own
vocabulary and group order within each sheet section. A label has no effect on resolution.

For example, a system can declare these groups.

```json
{
  "mechanicTypes": [
    { "id": "demo.interrupt", "name": "Interrupts", "kind": "capability" },
    { "id": "demo.trait", "name": "Traits", "kind": "feature" },
    { "id": "demo.reserve", "name": "Reserves", "kind": "resource" }
  ]
}
```

A feature can grant one or more capabilities. These fragments show a
feature's mechanics and the corresponding capability definition fields.

```json
{
  "mechanics": [
    { "kind": "grant", "definitionRef": "demo.intercept" }
  ]
}
```

```json
{
  "id": "demo.intercept",
  "kind": "capability",
  "name": "Intercept",
  "capability": {
    "activation": "demo.interrupt",
    "trigger": "When an ally is attacked",
    "costs": { "demo.interceptions.current": { "kind": "literal", "value": 1 } }
  },
  "mechanics": [
    { "kind": "grant", "definitionRef": "demo.interceptions" }
  ]
}
```

Each capability's `activation` MUST identify a declared capability type.
Features, types and resources MAY use `mechanicTypeRef` to join
a declared group of their own kind. Only systems can declare types. These
constraints also apply to homebrew definitions after composition.

The optional `trigger` describes a circumstance the player checks. Use
`availability` for a machine-checkable condition. A resolver can report
`grantedBy` as a map from active IDs to direct granting definition IDs
for milestone grants and `grant`. Multiple grants of the same ID still
activate one definition per subject.
A sheet can display grants in a plan preview without applying proposals.


### Capabilities

A capability has a system-defined `activation` string and optional boolean
`availability` expression. `costs` and `gains` map active resource current value IDs to
nonnegative numeric expressions. An action with insufficient funds cannot
be proposed. Resolve costs before gains and cap gains at any declared resource
maximum. A value used for a cost, limit or maximum can itself depend on a
modified calculation. Consumers MUST NOT execute arbitrary author code.

A protocol MAY declare `onUse` with `availability`, a player-facing
`reason` for a false condition, `costs` and `gains`. Each effective protocol
contributes once per capability, including inherited or temporarily supplied
conformances. All conditions must pass. Evaluate amounts in the pre-use
projection and sum by target pool before checking costs. A gain in this
proposal cannot fund a cost. Activation remains a presentation grouping.

In these expressions and the capability's own availability, costs and gains,
`rolemodel.context.property.<name>` reads the effective published property.
`rolemodel.context.owner.<value-id>` addresses the document root, including
when the acting subject is the root. The latter also works as a cost or gain
key. An unqualified key addresses the acting subject. Explicitly shared
values alias the same active owner pool. An inactive pool is unresolved.

For example, a protocol charging the owner a modifiable price could declare

```json
{
  "requiredProperties": ["price"],
  "onUse": {
    "costs": {
      "rolemodel.context.owner.demo.energy": {
        "kind": "reference",
        "valueRef": "rolemodel.context.property.price"
      }
    }
  }
}
```

A capability MAY declare `roll` with a published dice `property`, a button
`label` and an optional signed integer `adjustmentProperty`. The proposal
carries the pre-use dice and adjustment. On the first nonempty fresh dice
component, roll the absolute adjustment in extra dice. Discard that many
lowest results for a positive adjustment or highest for a negative one.
Discard earliest ties first and retain original order. Apply the modifier
once. Other components and stored results remain unchanged. The host may
preview without spending. For confirmed use, compute the result and proposed
state before publishing either. A failed roll or cancellation spends nothing.

### Resources and ownership

A `resource` definition MUST supply a `resource` contract. Its
`currentValueRef` and optional `maximumValueRef` identify distinct values.
Both are numeric except for a stored dice list as described below.
Without a maximum, the pool is a nonnegative counter. It MUST start
`empty` and omit dice and capacity policy. It has no capacity record,
maximum property or full event. A reset returns it to zero.
The current value uniquely identifies the pool within a subject. Change it
through state transitions. Derivations and modifiers can target the maximum
and the expressions used to spend or recover the resource. A feature,
capability, type or effect activates a pool with an ordinary grant. Granting
the same resource twice on one subject shares it. For independent copies use
distinct resource definitions or separate child instance IDs. A child uses
local state unless it explicitly shares a value with the root.

For example, the Intercept capability above can grant this pool. The
surrounding system defines the two integer values and the round event.
The maximum has a default of one.

```json
{
  "id": "demo.interceptions",
  "kind": "resource",
  "name": "Intercept uses",
  "resource": {
    "currentValueRef": "demo.interceptions.current",
    "maximumValueRef": "demo.interceptions.maximum",
    "initial": "maximum",
    "capacityPolicy": "spent",
    "display": "inline"
  },
  "on": [
    { "eventRef": "demo.round", "resourceRef": "demo.interceptions" }
  ]
}
```

`initial` is `empty` or `maximum` and applies only when the subject lacks
a current value. Zero is an explicit value. Store the last committed
maximum under the current value ID in `state.capacities` or the child’s
`capacities`. A capacity change uses the following policy.

| Policy | Effective current quantity |
|---|---|
| `current` (default) | Keep the recorded amount. |
| `spent` | New maximum minus the previous deficit. |
| `fraction` | Preserve the previous fraction, or zero if the old maximum was zero. |
| `refill` | Set to the new maximum whenever capacity changes. |

Clamp to zero through the effective maximum and round fractional integer
quantities down. A projection MUST NOT persist adjustments. When committing
a live build change, record the effective current value and maximum together.
Deactivating a grant leaves its stored values dormant.

`display` is an optional hint. `primary` lists the pool independently,
`inline` shows it by consuming capabilities, `owner` identifies the
granting definition and `hidden` suppresses the separate control.
One operation can consume several pools. All its costs must be affordable.

### Stored dice

A resource MAY supply `dice: { "facesRef": "demo.faces" }` with optional
`minimumRef` for a floor on new results. The references and maximum are
integer values. Use an initially empty list for the current value and omit
numeric capacity policies. Each element has an identity within the pool.

```json
{ "kind": "rolledDie", "id": "die.first", "faces": 4, "result": 3 }
```

Store each accepted result unchanged until spent or cleared. Equal rolls
remain distinct. Projections expose the list as `dice` and its length as
`current`. Capacity changes do not silently discard dice. A gain rolls
even at capacity, then the player chooses which dice to retain if needed.
Costs select individual IDs to spend. For an event response targeting a dice
pool, a positive amount adds rolls, a negative amount spends dice, and an
omitted amount clears the pool.

The reference proposal functions take a fourth argument for host decisions.
A `roll` request expects an array of fresh ID and result pairs. A `keep` or
`spend` request expects distinct IDs from the supplied dice. The host
must reuse the same rolls when confirming. Resolution never rolls dice.
`appendAll` appends a list's individual elements to another list. A
`rolledDie` in a roll contributes its stored result each time.

### Addressable properties

A definition MAY publish `propertyRefs` mapping property names to value IDs.
Protocols MAY specify `requiredProperties`. A concrete definition conforming
directly or transitively MUST publish those keys. Capability projections
provide each property's value and reference for inspection. An unresolved
property makes that operation unavailable without blocking unrelated actions.
A modifier can filter a target by a published property using
`whenProperty: { "key": "attackStat", "equals": "STR" }`. Test the resolved
value on the target, including any selection made for this use. A missing
property does not match.
A bounded resource automatically publishes `maximum`. A modifier targets either a
`targetValueRef`, or a `property` and exactly one of `definitionRef` and
`protocolRef`. The latter matches active definitions declaring that
conformance and publishing the property. Expand each modifier once per
distinct matching value before normal phase ordering. The modifier's source
remains the definition that contributed it.

```json
{
  "kind": "modify",
  "definitionRef": "demo.interceptions",
  "property": "maximum",
  "operation": "add",
  "phase": "add",
  "priority": 10,
  "value": { "kind": "literal", "value": 1 }
}
```

`attached: true` on a property modifier evaluates its condition and amount
on the root and selects properties on each child directly attached to it.
An optional `sourceProtocolRef` restricts this selection to children whose
active source type or effect conforms to that protocol. For example, match
an attack capability with `protocolRef` and an axe with `sourceProtocolRef`.
The capability need not conform to the source's protocols.
Removal of the attachment removes that contribution. The normal modifier
rules also apply to published values used in cost, availability, recovery,
duration and effect expressions. An optional capability `activationRef`
reads a value selecting a declared capability type. A system may publish
other properties such as target count and use them in its own expressions.

### Events, effects and proposals

An `event` is a system-defined occurrence. An active definition MAY supply
an ordered `on` array. Each entry identifies an `eventRef`, an optional
boolean expression `condition` and exactly one response.

| Field | Response |
|---|---|
| `resourceRef` | Reset the active pool to its maximum (zero for counters), or add a signed expression `amount` and clamp to its bounds. |
| `emitRef` | Enqueue another event. |
| `startRef` | Activate or restart an effect on this subject. |
| `endRef` | Remove a previously started effect. |

A capability MAY list event IDs in `emits`. A watched event instead observes
changes to a resource, for example
`"watch": {"resourceRef": "demo.health", "change": "full"}`.
The changes `increase`, `decrease`, `full` and `empty` require an actual
change in current quantity. The last two require crossing into that state.
Hosts MUST NOT manually initiate a watched event.

An effect MAY specify `duration`, for example
`{"eventRef": "demo.round", "occurrences": {"kind": "literal", "value": 3}}`.
Evaluate the positive integer occurrence count when started. The subject's
`effects` map stores the remaining count by effect ID, or zero until explicitly
ended. This also represents a period such as combat. Effects are activation
roots and use the same grants and modifiers as other definitions.

The reference API exposes `proposeEvent`, `proposeUse` and `proposeChange`
in [events.mjs](src/events.mjs). An event is available when granted, when an
active definition responds to it or when it advances an active duration.
A proposal applies direct writes to a private working projection and queues
explicit events followed by watched events in ID order. Each event:

1. Advances existing durations and removes effects reaching zero.
2. Evaluates responses against the pre-event projection in ascending owner
   ID and declaration order. Resource writes accumulate in this order.
3. Re-resolves the subject with the new state, then queues resulting watched
   events. Newly started effects begin counting on the next occurrence.

Process the queue first in, first out. A repeated event in its own causal
chain, more than 128 occurrences, or an unresolved required response aborts
the entire proposal. A proposal carries absolute writes, effect and capacity
changes and the contributing event log. The log need not be persisted.
For a child spending or replenishing root resources, resolve the owner's
writes and watched events on a private copy first. Then process local writes
and events on that copy. The proposal includes the owner portion under
`ownerProposal`. Both portions MUST commit together or be discarded together.
The host decides whether to commit with `applyProposal`. Hosts MUST discard
a proposal after intervening changes and MUST NOT commit a preview.
The [spellcaster example](examples/valid/spellcaster.rolemodel.json) includes
a combat-limited spell, rest recovery and independently charged runes.


## Resolution

A conforming resolver accepts an instance or template document, optional
subject ID, optional `rolemodel.context.input.*` values
and an optional projection level. The default projection is `attainedLevel`.

It performs these steps:

1. Recursively index root and nested definitions, then validate the JSON Schema
   and semantic constraints.
2. Apply explicit overrides.
3. Replay advancement steps through the projection level.
4. Compute the level of each progression track.
5. Activate system, types, origins, effects, attachments and reached milestones.
6. Classify selections and activate valid selected options.
7. Expand grants, conformances, extensions and conditional contributions to a fixed point against effective values.
8. Reject grant cycles and expression cycles.
9. Resolve base and derived values.
10. Apply modifiers in phase order.
11. Resolve resources and capability availability against current state.
12. Return values, active definitions, selection statuses, capability
    availability, source traces, and diagnostics.

Grant expansion MUST be deterministic. When several definitions become active
in the same iteration, the resolver processes their IDs in ascending order.

The system definition is always active on the root. An effective value consists
of its base or derived expression plus its active modifiers. Expressions that
depend on another value observe that value after its modifiers, not its
unmodified base.

Projecting above or below `attainedLevel` changes only the resolved result. It
does not mutate the document.

## Resolved caches

`resolved` may contain results for several projection levels. Each entry names
the resolver profile `rolemodel.character-resolver/0.2.0`.

`inputDigest` is SHA-256 over the RFC 8785 canonical form of the complete root
document with the `resolved` property omitted. It is written as `sha256:` plus
64 lowercase hexadecimal characters.

A consumer MUST ignore a cache when:

- The digest does not match.
- The resolver profile is unsupported.
- The cache does not match the requested projection.

Cached values are never character inputs. A consumer may discard or rebuild
them at any time.

## Diagnostics

Diagnostics contain a severity, namespaced code, message, and optional related
identifier.

- `info` explains a result without affecting conformance.
- `warning` reports retained but inactive data or unsupported automation.
- `error` means the requested projection cannot be resolved completely.

A resolver SHOULD return all independent diagnostics it can find in one pass.

## Versioning

`rolemodelVersion` identifies the file-format contract. A change that alters
existing field meaning, resolver order, or calculation results requires a new
incompatible version.

A definition can specify an exact `version` independent of its owner. The
default is the version of its effective source. `rules.pins` maps definition
IDs to required exact revisions. A mismatched or missing pin target is invalid.
A document contains one revision per ID. Newer publications MUST NOT silently
replace embedded dependencies. Select compatible releases before assembling
the portable bundle. Version range solving is outside the 0.2 resolver.

Rule source versions are independent of the Rolemodel version. D&D SRD 5.1 and
5.2.1, for example, are separate system definitions and MUST NOT share a
mutable definition ID.

## Deferred work

Version 0.2 reserves no event-history fields. Later versions may define audit
or replay records without making all character state event-sourced.
