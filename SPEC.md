# Rolemodel 0.2 specification

## Status

This document defines Rolemodel 0.2. The key words MUST, MUST NOT, SHOULD,
SHOULD NOT, and MAY are normative requirements.

Rolemodel is an open, system-independent model for tabletop RPG rules and
instances. This draft defines portable JSON and YAML encodings and a deterministic
resolver. Distribution, authoring tools and presentation are separate concerns.
A conforming portable file MUST be usable without a network connection, an
authoring runtime or installed rule books.

Resolution reads inputs, current state and optional context. It can propose
changes to state. Applications decide whether to apply them. Combat sequencing,
target selection, dice rolling, action execution, clocks and event replay belong
to the host. See [the optional transport profile](PROTOCOL.md).

## Conformance

A Rolemodel document conforms to version 0.2 when it:

1. Is UTF-8 JSON or Rolemodel YAML and validates against `schema/rolemodel.schema.json` after decoding.
2. Passes the semantic rules in this specification.
3. Uses only the core expression operators and mechanics defined here for
   values that claim standard resolver support.
4. Contains every source and definition referenced by the character, its
   current state, and its planned selections.

A conforming resolver MUST implement the resolution sequence in this document.
It MAY decline to resolve a structurally valid document after returning a
specific diagnostic.

## Portable encodings

JSON defines the common data model. A complete YAML file MUST contain one YAML
1.2 document with string keys, unique mappings, finite numbers and no YAML alias nodes.
The explicit JSON structure is always valid in YAML. The following shorthand
forms MAY be mixed with explicit fields. Readers MUST expand them before
schema validation, reference resolution and digest computation.

- At the root, `character example.ada` supplies the `document` field with
  `kind: character` and `id: example.ada`. The mapping holds the remaining
  document metadata. The same rule applies to instance, template and ruleset.
- In a root or nested definitions table, `kind qualified.id` supplies the
  table key, kind and ID. In a capability declaration, fields from the
  capability and resourceAction schemas may appear directly on the definition.
  A direct inputs mapping expands to a list in declaration order, with each
  key supplying the input ID. Conflicting or duplicate declarations MUST fail.

Both JSON and YAML support the same [expression shorthand](#expression-nodes).
Readers MUST expand shorthand before validating the common data model,
resolving references or computing digests.

Round trips MUST preserve all model values, array order, extension data and
embedded sources. Formatting, comments and mapping order outside ordered input
declarations have no model significance. Authoring modules are separate build
inputs. They need a base document before they can be opened for play.

## Scoped definition names

A root declaration uses a qualified ID, explicit alias or a name relative
to its namespace. A nested declaration may use a local name matching
`[A-Z][A-Za-z0-9]*`, appended verbatim after a dot to the enclosing ID.
Under `example.Hero`, `Wizard` therefore declares `example.Hero.Wizard`
with no case conversion. The display name has no effect on identity.
In JSON a local key can supply the ID of the nested record. In YAML the
declaration key also supplies its kind. In authoring files, child
declarations may be placed inline in the parent body or nested under
`definitions`, but not both at the same level.

Readers MUST index all children before resolving their references. A direct
child with a matching qualified ID also introduces the same local name.
A descendant may be addressed through its visible parent, as in
`Wizard.Focus`, including through intervening lowercase namespace segments
such as `level1.Rage`. Operation locals have priority in their formulas.
Within each lexical scope, explicit aliases take precedence over child names.
Then search enclosing definitions, document aliases and the embedded
system's aliases. An exact qualified definition ID always takes priority
over a relative path. A name with no visible binding MUST NOT be guessed
from an unrelated definition with a similar ID.

Writers should prefer a visible local or relative name when it resolves
to the identical ID. Use a qualified ID if shortening would change the
binding.

## Namespaces, public aliases and explicit imports

A module or document MAY specify a default `namespace`. A `namespace name`
block groups declarations and preserves case verbatim. By convention,
organisational namespaces and namespace shorthand use `lowerCamelCase`,
while definitions use `PascalCase`. Grouping creates no runtime definition.
Readers MUST register declarations before resolving references, including
forward references across blocks.

An `alias Name: Target` declaration publishes an alternative qualified name
for an existing definition in `rules.publicAliases`, such as
`game.stat.STR` targeting `game.stat.Strength`. A public alias MUST
target a definition (not a namespace), MUST NOT conflict with a definition
ID or inherited alias, and MUST NOT form a cycle. Children of an aliased
definition remain addressable through the alias (for example,
`Fury.Maximum` resolves to `...FuryDice.Maximum`). Compilers resolve public
aliases to canonical IDs and preserve `rules.publicAliases` on export.

The `using` mapping binds case-sensitive names to existing paths. It performs
no package loading or activation. Each key is a source path. A scalar value
is a local name for that path (such as `game.event: event`). A nonempty array
lists direct members to bind. A string names one member. A single-entry
object maps a source member to its local name. For example,
`game.action: [Defend, Damage: TakeDamage]` binds `Defend` and `TakeDamage`
only. Wildcards, empty lists and duplicate names in one mapping are invalid.

File and block imports are lexical. Names declared locally take precedence
over file imports. An individual definition can bind names for its body and
children. Module imports MUST NOT be re-exported to subsequent modules.
Explicit package and document bindings are shared within their own scope.
A declaration resolves its own ID in the containing scope. Operation inputs
and selection `.results` have priority in their formulas.

Portable writers use `using` for explicit bindings. The reference compiler
normalises shared bindings to the existing `aliases` table in the expanded
schema. A writer may retain an expanded table when grouping would lose a
binding. Source layout and namespace blocks need not survive export.

Implicit runtime context uses a `$` prefix in formulas and context-keyed
maps, compiling 1:1 to `rolemodel.context.*`: `$roll.<field>`,
`$property.<name>`, `$use.outputs.<name>`, `$item.<field>`,
`$operation.<field>`, `$input.<id>`, `$characterLevel`, `$attached`, and
alias-aware reference roots `$active.<id>`, `$owner.active.<id>`,
`$owner.<id>`, `$linked.<id>`,
`$progressionLevel.<id>`, `$before.<id>` and `$after.<id>`. In operation
changes and outputs, declared input names and selection `.results` stay bare,
and `$total` refers to `rolemodel.context.operation.total`. In contribution
`value` and `when`, a contribution's own declared `input.id` stays bare and
refers to `rolemodel.context.operation.selection`. Explicit aliases take
precedence over `$` compaction on export.

Readers MUST expand aliases in identifier fields, identifier-keyed maps,
capability activation references and expression references before validating
the expanded model. Literal strings, display text and extensions are data.
Duplicate expanded keys and conflicting bindings merged into the same scope
MUST fail. Alias declarations MUST survive serialization. Writers may choose
any visible name that resolves to the original ID or use the full ID.
The resolver receives fully qualified references.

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
  `minimum` and `maximum` bounds are inclusive. An optional `roll` object
  (`count`, `faces`, optional `keep`: `highest`, `lowest`, or `all`) lets
  editors offer a dice roll button for the input.
- With `targets`, the recorded value MUST be one of the listed numeric value
  IDs. Add one to the chosen target.

These are additive modifiers at priority 10 owned by the progression. Missing
inputs contribute nothing. An editor can leave them pending when planning.

### Protocol properties and derived ranks

A protocol declares required properties in `properties`. Each key has one
of two contracts.

| Declaration | Binding |
|---|---|
| `{type: reference, conformsTo: game.class}` | A fixed definition ID whose target conforms to the named protocol. Choices and rank expressions can follow it before activation. |
| `{type: value, valueType: integer}` | A value ID with the specified value type. The receiving subject supplies the calculated value at resolution time. |

Both use the same `propertyRefs` map on the conforming definition. JSON and
YAML authors can put a binding directly on the definition when its name is
distinct from built-in fields. Protocols inherit the properties of their
parents. Repeated declarations must agree on the type and target constraint.
A concrete definition must supply all inherited properties. Additional
value bindings can be published without a protocol declaration.

A protocol MAY declare `appliesTo` as a single concrete definition kind or
a non-empty list of unique concrete kinds (`protocol` and `extension` are
disallowed). Omitting `appliesTo` leaves the kind open. Protocol inheritance
intersects `appliesTo` across all ancestors. An empty intersection, or a
constraint that excludes `progression` on a protocol with `rank` or excludes
`capability` on a protocol with `onUse` (directly or inherited), is a
compilation error. Kind constraints apply to declared `conformsTo`, extension
targets (`extendsRef`), choice filters (`optionFilter.kind` combined with
`optionFilter.conformsTo`), and `confer` mechanics.

A progression can declare a `rank` expression or inherit one from a protocol.
An explicit expression overrides inherited defaults. Competing defaults
require an explicit choice. In a rank formula, `owner.level` is the projected
character level and `school.rank` reads the rank of the progression bound to
the declared property `school`. An unearned progression has rank zero.
Ordinary value references also work. Cycles between rank references are
invalid. A result must be a non-negative safe integer. An unresolved rank
produces a diagnostic and grants no milestones.

A derived progression contributes its rank and reached milestones only
while active. It cannot have a direct track or take an advancement step.
Its rank appears in `progressionLevels` and the progression-level context
alongside accepted direct ranks. A definition that simply forwards another
track's rank via `progressionRef` cannot also declare or inherit a rank.

A choice's `optionFilter` can match a declared protocol using `conformsTo`
and require exact reference bindings using `where`, or restrict candidates
to direct child definitions of a container using `within` (which accepts
`self` in authoring files and portable exports). These constraints combine
with kind, category and tag filters. Candidate discovery precedes activation,
so runtime conformance grants cannot supply these static contracts.
In authoring files, `minimum`, `maximum` and `optionFilter`
may be written directly on the `choice` declaration (defaulting `minimum` and
`maximum` to `1`), or nested under `choice`, or via `selection` shorthand for
a single required pick. Do not mix inline fields with `choice` or `selection`.
When a `choice` declares child definitions and omits `optionFilter`
and `selection`, all direct children MUST share one selectable kind; the compiler
defaults `optionFilter` to `{kind: <kind>, within: self}` (and `minimum`/`maximum`
to `1`). Mixed or non-selectable children require an explicit `optionFilter` or
`selection`.

A `query` definition is a named filter returning the sorted list of matching
definitions. It knows nothing about `choice`. Queries default to
`scope: "active"` (matching active definitions on the subject) and also accept
`scope: "defined"` (matching all definitions in the ruleset). Both `query` and
`choice.optionFilter` share the same filter matchers:

- `kind` (single kind or list), `conformsTo` (single protocol or list — all
  listed protocols must match), `where` (exact `propertyRefs` equality),
  `category`, `within`, `sourceRef` (single source or list), `activation`
  (single activation or list)
- `tagsAll`, `tagsAny`, `tagsNone`
- `in` and `exclude` (referencing other `query` definitions; cycles are invalid)
- Boolean combinators `allOf`, `anyOf`, and `not`

A choice's `optionFilter.exclude` omits matching options already active from
direct grants or other choices (without excluding the choice's own current
pick). Formulas can read a query directly with existing list operators such as
`count(SavageArsenal)` and `contains(SavageArsenal, "...")`. See
[the authoring example](AUTHORING.md#protocol-defined-progressions).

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

The reference resolver exposes `capacityUsage` on each resolved subject.
Entries are keyed by capacity value ID. They report the sum of incoming
reservations, zero for unused capacity, or `null` for unresolved usage.
Recompute usage from links on each resolution. Do not persist a second
counter in character state.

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
- `choice`
- `feature`
- `capability`

System concepts such as class, subclass, ancestry, feat, or playbook are
represented by these core kinds, protocols, properties, categories and tags.
A class and its subclasses can each be progressions. Any matching definition
(such as a feature, progression, capability, or type) can be selected by a choice.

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
values and sections, `section: true` (valid only on `protocol` definitions)
marks a `protocol` as an ordered sheet section bucket for its allowed kinds,
`prominent` highlights scores and `hidden` suppresses inferred display.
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

Expanded IDs remain globally unique within the document. Moving a local
declaration changes its derived ID. Preserve the qualified ID explicitly
when moving a definition without changing its identity. Containment alone
never grants a capability, adds a conformance or activates a definition. A resolver MUST recursively index the complete tree and reject an ID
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

Only fields defined as expressions by the schema interpret formula syntax.
In both encodings, readers MUST apply the following rules in these fields,
including expression children of structured nodes.

- A string starting with `==` is a literal with one leading equals sign removed.
- A string starting with a single `=` contains a [formula](AUTHORING.md#formulas),
  including dice literals (`1d20`, `1d10["Slashing"]`) and `lookup(...)`
  expressions. For example, `"=dusk.will + 1"` adds one to a referenced value.
  Invalid formulas MUST produce a diagnostic.
- Other strings, numbers and booleans are literals.
- An explicit expression object retains its node type. A literal node's
  payload is always data, even if it begins with `=`.

Ordinary data, IDs, reference fields, lookup keys and extension data retain
their original meaning. Exporters SHOULD prefer shorthand when decoding it
reproduces the same expression tree. Otherwise they MUST use the explicit
structure. The expanded model uses these tagged objects:

- `literal` contains a typed literal.
- `reference` names a value definition.
- `operator` applies one core operator to its arguments.
- `conditional` selects `whenTrue` or `whenFalse` from a boolean condition.
- `lookup` selects an expression by the string form of its input.

Core operators are arithmetic, minimum, maximum, sum, count, floor, ceiling,
absolute value (`abs`), comparison, boolean logic, and collection membership. Their spellings are
enumerated in `schema/expression.schema.json`. `addDiceModifier` takes dice and
an integer and returns the same dice with that amount added to the modifier.
`list` builds an ordered list from one or more scalar arguments. For example,
a system can derive a list of dice and append another component by modifier.

The expression dependency graph MUST be acyclic. Every reference MUST resolve
to a value definition or a character value allowed in the current evaluation
context. Operand and result types MUST agree with the operator.

Resolvers expose these read-only context values without embedded definitions:

- `rolemodel.context.active.<id>`, true when the definition is active on the current subject.
- `rolemodel.context.owner.active.<id>`, true when the subject is an owned instance
  and the definition is active on its root. Both checks are boolean in calculations,
  contributions, operations and event responses.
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
Value properties resolve on the receiving subject. A grant must supply
any required value bindings absent from its target. Missing, mistyped or
unresolved bindings exclude the grant. A grant cannot change a fixed
reference or introduce a protocol requiring a new static relationship. Incompatible bindings for the same target and key
exclude the conflicting grants and produce a diagnostic. Declared properties
remain intact. Bindings reference ordinary values and do not copy them.
Runtime conformance grants also enforce `appliesTo`, excluding incompatible
targets with a `conformance.kind` diagnostic.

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
5. `collection`, using `append`, `appendAll`, `remove` or `removeAll`.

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
filter may constrain kind (`feature`, `progression`, `capability`, `type`, or
`effect`), category, protocol conformance, and required tags. The selected
dependency closure only needs to include chosen options.

Eligible options must match the filter and meet their requirements. When
`optionFilter.exclude` references a `query`, options matching that query that
are already active from direct grants or other choices are excluded (a choice
never excludes its own current pick).
If a selection is invalid, none of its options become active
through that choice. The reference resolver exposes active `decisions` with
eligible and selected IDs and cardinality for use by editors.

### Activations and sheet sections

Activations and sheet category buckets are ordinary `protocol` definitions in
`rules.definitions`. Because they are first-class protocols, homebrew packs can
declare new activations (for example rituals or lair actions) or new sheet
buckets without modifying `system`, and they participate in `using:`, `alias`,
`locales/` overlays, `query`, `optionFilter`, and protocol mechanics.

Use `appliesTo` to constrain which definition kinds a section protocol accepts
(`capability`, `feature`, `resource`, `type`, or a list). Set
`presentation.section: true` (allowed only on `protocol` definitions) and
`presentation.order` to mark a protocol as an ordered sheet section; consumers
sort sections by `presentation.order` (default `0`), then `name`, then `id`.
The helper `sectionOf(def, defs)` returns the single deterministic primary
section protocol for a definition by checking its declared protocols and
transitive ancestors in `(presentation.order ?? 0, name, id)` order (so a
child activation protocol such as `OneAction -> Action` maps to `Action`'s
section). Features, resources and types join a sheet section through
`conformsTo`. A type referenced in `track.instances` or
`character.build.instances`, or one that (directly or via a protocol) grants a
`relationshipChange` capability, is inferred as an owned instance type; other
visible types (including types conforming to non-attachable `type` section
protocols such as ancestries or backgrounds) remain character root types.

A system MAY set `activationProtocolRef` to a `protocol` whose `appliesTo`
allows `capability`. When `activationProtocolRef` is set, every
`capability.activation`, dynamic `activationRef`, and `query`/`optionFilter`
`activation` target MUST transitively conform to (or equal)
`system.activationProtocolRef`, rejecting non-activation capability protocols
(such as attack or turn-timing markers). When omitted, any capability-compatible
protocol is accepted.

For example, a system or homebrew pack can declare these section protocols:

```json
{
  "demo.interrupt": {
    "id": "demo.interrupt",
    "kind": "protocol",
    "name": "Interrupts",
    "appliesTo": "capability",
    "presentation": { "section": true, "order": 20 },
    "automation": { "coverage": "complete" }
  },
  "demo.trait": {
    "id": "demo.trait",
    "kind": "protocol",
    "name": "Traits",
    "appliesTo": "feature",
    "presentation": { "section": true, "order": 10 },
    "automation": { "coverage": "complete" }
  },
  "demo.reserve": {
    "id": "demo.reserve",
    "kind": "protocol",
    "name": "Reserves",
    "appliesTo": "resource",
    "presentation": { "section": true, "order": 10 },
    "automation": { "coverage": "complete" }
  }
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

Each capability's `activation` is either a single protocol identifier or a
non-empty list of unique protocol identifiers (`identifier | identifier[]`),
each identifying a declared activation protocol (conforming to
`system.activationProtocolRef` when declared, and allowing `capability`).

Discovery and execution treat multi-activation capabilities with **OR
semantics**:

- **Discovery** (`query`, `optionFilter`, `sectionOf`, and `protocolsOf`): a
  capability matches `filter.activation` if any of its candidate activations
  (or any of their protocol ancestors) matches any ID in `filter.activation`.
- **Execution** (`availability`, `proposeUse`, `startOperation`): each
  candidate activation branch is evaluated independently (the capability plus
  its explicit `conformsTo` plus that single candidate activation and its
  ancestors — candidate activations are never AND-ed together). A capability is
  available if at least one branch is available. Resolved capabilities expose
  `availableActivations`, per-branch `activations[id]`, and the effective
  single `activation` (first available branch, or first declared if none).
  Callers can pass `{ activation }` to `proposeUse` or `startOperation` to
  execute a specific available branch and apply only that branch's `onUse`
  costs, gains, and availability.
- **Dynamic `activationRef`**: overrides static `activation` at runtime with
  either a single protocol ID string or a list of protocol IDs, each validated
  against `system.activationProtocolRef` and capability compatibility.

The optional `trigger` is descriptive text for a circumstance the player checks.
Use `contributions` to hook into an operation and `availability` for a
machine-checkable condition. A resolver can report
`grantedBy` as a map from active IDs to direct granting definition IDs
for milestone grants, milestone choices, `grant`, and selected choice options. Multiple grants of the same ID still
activate one definition per subject.
A sheet can display grants in a plan preview without applying proposals.

### Activation costs and activities

An activation protocol can set a default price and a policy for paying it over
several uses. The following example uses compact authoring syntax.

```yaml
protocol demo.Action:
  name: Action
  appliesTo: capability
  onUse:
    activationCost: { resourceRef: demo.Actions, amount: 1 }
    continuation:
      minimumCost: 2
      payment: maximum
      sequential: true
      allowFreeActivations: true
      pricing: fixed
      interruption: cancel
      effectRef: demo.Concentration
      interruptedBy: [demo.Incapacitated]

capability demo.Channel:
  name: Channel
  activation: demo.Action
  activationCost: 5
  costs: { demo.Mana.Current: 2 }
```

Look up each of `activationCost` and `continuation` independently on the
selected activation, then its ancestors in breadth-first declaration order.
Use the first declaration of each. A capability's `activationCost` expression
overrides the amount on that branch. The price is a nonnegative integer paid
from the character's numeric resource, including for actions on owned items.
Ordinary `costs` remain additive. An activation without a price keeps its
existing behaviour. Without a continuation policy the full price is due at once.

With three actions left, Channel spends three, records 3 of 5 and starts
Concentration. The next use spends the remaining two actions and two mana,
resolves the capability and clears progress. Resource resets alone never
advance an activity. Each use rechecks the selected branch, requirements and
available resources.

- `minimumCost` defaults to 2. An optional boolean `condition` gates splitting
  a payment. `payment` defaults to `maximum`, which spends as much as possible
  up to the outstanding balance. With `playerChoice`, callers may pass
  `amount` to `proposeUse` from 1 through the quoted `payment.maximum`.
- `sequential` defaults to false. When true, an active installment blocks other
  priced activations, including reactions. Set `allowFreeActivations` to false
  to block free activations too. Events and explicit abandonment remain available.
- `pricing` defaults to `fixed`, preserving the initial total. `dynamic`
  recalculates the total each use and credits all payments. If the new price
  is already covered, the next use completes with zero further activation cost.
- Ordinary costs must be affordable when starting. `costTiming` defaults to
  `completion`. With `upfront`, pay the capability and protocol costs once
  on the first installment. Prepayment supports numeric character pools.
  Gains, rolls, input-dependent operations, emitted events, relationship
  changes and sub-actions resolve only on completion.
- `effectRef` holds one indefinite effect during progress. Losing that effect
  or receiving an event in `interruptedBy` interrupts the activity.
  `interruption` defaults to `cancel`, discarding progress and retaining
  expenditure. `pause` releases the lock and preserves credit. `refund` ends
  the activity and restores payments up to each pool's maximum. Explicit
  `proposeAbandon(doc, root, activity)` ends even a paused activity and only
  returns payments under `refund`.
- A capability's `sustainRef` starts an indefinite effect upon completion.
  It can retain the same effect as `effectRef` without retaining the activity
  or its sequential lock. An occupied effect must be released before reuse.

Store unfinished work in `character.state.activities`, keyed by `subject`,
`capabilityRef` and `activation`. Each entry records `resourceRef`, `required`,
`paid`, optional `paused` and any `upfront` payments by current value ID.
A branch's resolved `payment.partial` indicates that the next use only
advances progress. Use `proposeUse` for that step, even for a spell whose
final step requires a roll or resource form.

### Sub-actions

A capability can declare an ordered `subActions` list. For example, this
parent includes two separate attacks in its own activation price.

```yaml
subActions:
  - actionRef: demo.Attack
    count: 2
    activationCost: included
    counterRef: demo.Attacks
    accounting: individual
```

Specify exactly one of `actionRef` or `filter`. Recompute eligible subject,
capability and activation combinations after each step. The parent and its
children form a single proposal. Missing required choices or unaffordable
expenses prevent the whole proposal. Children cannot themselves have
sub-actions or start an installment. Limit the proposal to 100 children.

- `count` defaults to one. With `chooseCount` it instead sets the upper bound
  for a player choice from one through that bound (default 100). `optional`
  allows skipping the group before its first use. `ifGranted` skips a named
  action only if no subject has the grant.
- `activationCost` defaults to `normal`. `included` waives only the activation
  price of the child. Equipment, ammunition, charges, ordinary costs and
  availability conditions still apply. `outcome` can select a declared roll
  outcome while retaining the roll, for example a guaranteed hit.
- `accounting` defaults to `individual`. For a resource identified by
  `counterRef`, `collective` applies its gain on the last use only and
  `exempt` suppresses the gain on every use. `ignorePenalty` defaults to
  true for `exempt` and false otherwise. It offsets a one-for-one negative
  roll adjustment by the current counter. Set it explicitly to control
  counting and the penalty independently.

The decision callback receives `count`, `subAction` (choose an option index,
or −1 to skip an optional group) and `invoke` for a roll or resource operation.
Use the supplied working document, actor, ID and activation for that operation.
Return its completed proposal. Plain child uses are handled by the engine.
Apply the parent proposal once with `applyProposal`, including its `steps`.

### Capabilities

A capability has an `activation` protocol reference and optional boolean
`availability` expression. `costs` and `gains` map active resource current value IDs to
nonnegative numeric expressions. A use requires sufficient funds for its
current payment and any applicable ordinary costs. Resolve costs before gains and cap gains at any declared resource
maximum. A value used for a cost, limit or maximum can itself depend on a
modified calculation. Consumers MUST NOT execute arbitrary author code.

A protocol MAY declare `onUse` with `availability`, a player-facing
`reason` for a false condition, `costs` and `gains`. Each effective protocol
contributes once per capability, including its activation protocol, inherited
protocols, and temporarily supplied conformances. All conditions must pass.
Evaluate amounts in the pre-use projection and sum by target pool before
checking costs. A gain in this proposal cannot fund a cost.

In these expressions and the capability's own availability, costs and gains,
`rolemodel.context.property.<name>` reads the effective published property.
A protocol property's identity is `(declaringProtocol, name)`: diamond
inheritance from a shared ancestor yields a single slot, whereas two
unrelated protocols declaring the same property name clash even when their
types match. Conforming definitions, `propertyRefs`, `modify`, `confer`,
`roll` and `$property.<key>` MUST qualify clashing names as
`<protocolId>.<name>` (or `<ProtocolAlias>.<name>` in authoring/compact
form); unqualified names remain valid when unambiguous and inside the
declaring protocol's own rules (`onUse`, `roll`, `contributions`, `rank`,
`modify`, `confer`). Sub-protocols redeclaring an ancestor's property emit
`property.conflict`. Duplicate bindings for the same slot (for example
binding both `Attack.distance` and `MeleeAttack.distance`) emit
`property.duplicate`, and unknown qualified keys emit `property.unknown`.
`rolemodel.context.owner.<value-id>` addresses the document root, including
when the acting subject is the root. The latter also works as a cost or gain
key. An unqualified key addresses the acting subject. Explicitly shared
values alias the same active owner pool. An inactive pool is unresolved.

For example, a protocol charging the owner a modifiable price could declare

```json
{
  "properties": { "price": { "type": "value", "valueType": "integer" } },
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
carries the pre-use dice and adjustment. An adjustment is an input to
the declared roll plan. Its sign has no intrinsic meaning. The host may
preview without spending. Only commit after the player confirms.

### Roll protocols

A `protocol` that allows capabilities MAY supply a `roll` object carrying
reusable roll configuration: `property`, `adjustmentProperty`, `groups`,
`steps`, `adjustmentInput`, `bindings`, `outcomes` and `onOutcome`. Any
capability conforming to a protocol with `roll` (statically or via `confer`)
automatically inherits that roll contract — matching `onUse` and `rank`.
`capability.roll` is optional and only needed for inline overrides (such as
`label` or `onOutcome`) or standalone rolls without a roll protocol.
`capability.roll.label` defaults to the capability's `name`.

On a protocol, `roll.property` (MUST be declared as a `dice` or `list` value),
`roll.adjustmentProperty` (MUST be declared as an `integer` value), and any
`rolemodel.context.property.*` referenced in the protocol's own `onUse`, `roll`,
or protocol-targeted `contributions` (excluding inline `contribution.check`
expressions, which may read `check.properties`) MUST be declared in
`properties` on that protocol or an ancestor (`property.unknown`,
`roll.property`, `protocol.property`). Standalone capabilities without a
protocol contract remain free to bind roll properties via `propertyRefs`.

Resolution follows the protocol hierarchy:

- For `property`, `adjustmentProperty`, `groups`, `steps`, `adjustmentInput`
  and `outcomes`, a local value wins; otherwise a single maximal
  (most-derived) protocol supplying that field wins. Unrelated sibling
  protocols supplying the same field emit `roll.conflict`. A capability roll
  requires a resolved `property` (`capability.roll`).
- `bindings` merge by `id` across inherited protocols and local overrides
  (conflicting sibling bindings for the same `id` emit `roll.conflict`).
- `onOutcome` merges additively across conforming protocols and local
  overrides, deduplicating emitted events.
- Each binding carries `id`, optional `name` (defaults to `id`), optional
  `where`, optional `when`, `orderBy`, `descending` and optional `count`.
  Selectors filter by exact matches in `where` and, when supplied, by the
  boolean `when` expression evaluated per die against
  `rolemodel.context.item.<field>` (`id`, `position`, `group`, `faces`,
  `naturalResult`, `result` and `kept`), `rolemodel.context.roll.adjustment`,
  bound capability properties and character values (unknown `$item.*` fields
  emit `roll.binding`). They optionally sort by `orderBy` (preserving input
  order for ties). When `count` is given, take exactly `count` items (a
  binding with insufficient matches cannot resolve). When `count` is omitted,
  the binding is variable-size: it matches zero or more dice and exposes
  `rolemodel.context.roll.<id>.results` only (never single-die fields or
  `draw.target`).
- `steps` name a `group`, an `operation` (`addDice`, `drop` or `keep`), a
  `count` expression, and an optional boolean `condition` expression. Both
  `count` and `condition` may read `rolemodel.context.roll.adjustment` as well
  as character values and bound capability properties. `adjustmentInput`
  supplies `negative`, `neutral` and `positive` display labels and enables a
  signed integer offset for this invocation (requiring `steps`; `roll.input`).
- A roll config on a non-protocol emits `roll.definition`; a roll protocol
  whose `appliesTo` excludes `capability` emits `roll.kind`.
- Semantic validation checks `rolemodel.context.roll.*` references
  (`roll.binding`), `rolemodel.context.item.*` fields in `binding.when`
  (`roll.binding`), outcome `draw.target` (must match a single-die binding)
  and `dieOperations[].target` (`roll.target`), and `onOutcome` keys
  (`roll.outcome`).

Only steps whose `condition` is omitted or evaluates to true participate. Sum
all active `addDice` counts into the size of the corresponding batch. Then
apply active `drop` and `keep` steps in declared order to kept dice, using the
same stable ordering. `drop` requires at least `count` kept dice; `keep`
retains up to `count` currently-kept dice (keeping all when `count` meets or
exceeds the kept count, and keeping none when `count` is zero). Counts must be
nonnegative integers. Held dice retain their stored value and are excluded from
these steps and bindings. Apply each fixed modifier once. The reference host
limits the initial pool to 1,000 dice.

A fresh die has a local ID, group, physical position, faces, naturalResult,
result and kept flag. Manual faces follow physical order. Digital rolls
draw independently into ordered slots. Never sort by value to assign
positions. Bind selections after dropping dice. The reference host
requests one confirmation per group, including follow-up groups.

A prerequisite `check` on a contribution uses the same roll-protocol contract:
it supplies a `dice` expression, optional `modifier`, `adjustment` and
`properties` expressions, plus an optional `protocolRef` and/or inline
`groups`, `steps`, `bindings`, `outcomes` and `onOutcome`. Any outcome
`emits` (including from `onOutcome`) dispatch to the root (or actor when
unowned).

### Resource grants and consumption

An initially empty numeric resource may declare a `grantPolicy`. Each such
resource tracks its own balance by source, open sequence and totals. The
ruleset supplies the meaning of a unit, the available rates and a distinct
completion event. For example, a crafting resource could declare

```yaml
grantPolicy:
  eventRef: forge.BatchFinished
  selection: automatic
  timing: retained
  combinable: true
  finishOnAction: false
  rates: { Plain: 1, Decorated: 3 }
  labels: { units: Pieces, rate: Finish, source: Materials, complete: Finish batch }
```

Each gain creates a grant attributed to the capability or event responder.
An unattributed balance is attributed to the resource. A source can set
`grantOverride` with a `resourceRef` and overrides for timing, combination,
individual rates, grant `type` (default `default`), numeric priority or
`expiresOn` events. Immediate grants expire on completion or the next
separate action. Retained grants last until expiry or reset. Only combinable
grants can share a sequence.

A capability with `consumeRef` accepts a `consumption` option in `proposeUse`.
Supply up to 256 ordered `segments` with positive integer `units`, a `rate`
key and optional `type` and `grantId`. The engine computes costs atomically.
In automatic mode an ID overrides the default order. Immediate grants come
first, then lower priority numbers, grants with expiry events, lower cost
and older IDs. With `playerChoice` every segment requires an ID. With
`explicit` the capability pins the source through `grantSourceRef`.

An immediate `grantOverride` on a capability that gains the resource may
set `consumeOnGain` to a rate key. The activation closes any open sequence
and spends only the new grant in a separate, completed sequence. Supply one
segment with that rate and a positive number of units up to the affordable
maximum. Omitting the report spends the maximum. Any unused portion expires.
The resolver emits each completion in order, with independent payloads and
source filters. The proposal summary retains the latest completion per event.

Set `complete` to false to continue a sequence. A completed report (the
default) may use an empty segment list to finish an open sequence.
`finishOnAction` closes an open sequence on another action when true.
Completion exposes `$event.units`, `$event.cost`, `$event.totalUnits`,
`$event.resourceRef` and `$event.grantIds`. A response with `grantSourceRef`
matches only grants spent in that sequence. Proposals expose `completions`
keyed by event ID.

The resolved `ledgers` and saved `character.state.ledgers` are keyed by
resource ID. Each grant records its ID, source, amount, cost spent, remaining
balance and units. Formulas can read `$ledger.forge.Materials.currentUnits`,
`currentCost`, `lastUnits`, `totalUnits` (including the open sequence) and
`remaining` using the same prefix. Resource resets clear grants and counters.

### Repeating a roll result

An optional `beforeRoll` contribution can replace the next matching roll with
the previous completed total and outcome. For example, in compact syntax:

```yaml
contributions:
  - id: echo
    protocolRef: demo.Attack
    stage: beforeRoll
    participation: optional
    costs: { $owner.demo.EchoUses.Current: 1 }
    repeatRoll:
      outcomes: [hit, critical]
      resetOn: [demo.TurnEnd]
      outcomeProtocolRef: demo.AttackRoll
```

Each matching completed operation with a true contribution condition replaces
the character's `state.storedRolls` entry keyed by `definitionId/contributionId`.
Store only the final `total` and `outcome` ID, including applicable bonuses and
extra dice. A result outside `outcomes`, a selected repeat, or a listed reset
event clears the entry. Previews and discarded proposals have no effect.
Multiple owned weapons can share the same contribution.

Resolve the saved outcome against the optional outcome protocol or the
current roll's outcomes. A conflicting forced sub-action outcome prevents
the choice. Required checks, normal costs, gains and outcome events still
apply. Return the saved result as a held part and skip the main draw,
rerolls, extra dice and further bonuses. No primary die is manufactured.
The preview's `replacement` label identifies this choice to clients.
A repeat cannot be combined with optional roll modifiers.

### Roll operations and contributions

An operation is a single invocation of a roll-bearing capability. Its
decisions and dice are transient. A new operation MUST start with no
optional contributions selected. Inspecting, selecting or deselecting
a contribution MUST NOT consume resources or reroll any die.

An active definition on the root or acting subject may supply
`contributions`. Each entry requires `id`, `stage` and `participation`
(`automatic`, `optional` or `required`), and targets exactly one capability
or protocol via `actionRef` or `protocolRef` (a `protocolRef` MUST be
compatible with `capability`). `id` must be unique within that definition.
`name` is optional and defaults to the defining entry's name; optional
`description` defaults to `presentation.summary` when `useRef` targets the
enclosing definition. An optional boolean `condition` controls eligibility;
evaluate it at entry to the named stage.

A contribution without `value` is a roll-stage hook (and MUST NOT specify
`when` or `input`). Its `stage` MUST be one of the built-in roll stages
below. When targeting via `actionRef`, the target MUST be a roll capability
(`contribution.target`).

| Stage | Decisions |
|---|---|
| `beforeRoll` | Choose adjustments before rolling, then keep and discard dice. |
| `afterRoll` | Inspect the kept dice. Apply selected `dieOperations` in order. |
| `afterOutcome` | Inspect the matched outcome and any extra rolls before settling the result. |

`automatic` entries apply when eligible. `optional` entries require explicit
selection, even if free. A `group` permits at most one selection at that
roll stage (or across a resource operation). Each group containing eligible
`required` entries needs exactly one
required selection (`contribution.group` requires `group` when `participation`
is `required`). A required choice never defaults to its first option.
All roll entries can supply `costs`, an integer `bonus` or `extraDice` via
expressions, and an optional `useRef` (see [Resource operations and corrections](#resource-operations-and-corrections)).
Only `beforeRoll` permits a signed `adjustment` (`roll.adjustment`) or a
prerequisite `check` (`check.timing`). Only `afterRoll` permits
`dieOperations` (`roll.timing`). Check the sum of base and selected costs
across stages against the original resources. The player can revise a stage
until advancing. Cancel discards the operation.

For example, a feature may offer a second attempt at the cost of one unit
from its owner’s pool.

```json
{
  "contributions": [{
    "id": "retry",
    "name": "Try again",
    "protocolRef": "demo.challenge",
    "stage": "afterRoll",
    "participation": "optional",
    "dieOperations": [{ "operation": "reroll", "target": "focus" }],
    "costs": { "rolemodel.context.owner.demo.energy": { "kind": "literal", "value": 1 } }
  }]
}
```

Ordered `outcomes` (inherited from a roll protocol or declared inline on
`capability.roll`) have unique local IDs and display names. The first true
`when` wins. The last entry is the sole unconditional fallback. Evaluate
once after die operations. A capability MAY also declare
`onOutcome: { <outcomeId>: { emits: [...] } }` to emit capability-specific
events for a shared protocol's outcome (`roll.outcome` rejects unknown
outcome IDs; `event.automatic` rejects watched events). `zero` forces the
total to zero. `note` supplies display text.
A `draw` names a single selected die via `target`. Roll its size again,
adding the new group to the total. The optional `count` defaults to one.
Repeat while `repeatWhile` evaluates to true, with `draw.result` set to the
first face of the new group. The host aborts beyond 1,000 additional dice.

Each die operation targets a local binding. `set` and `add` use an integer
`value` expression or a player-entered face (`input: true`). They preserve
the natural face. `clamp: true` bounds the result to 1 through the die
size. `reroll` replaces both faces, unless `keep: "playerChoice"` allows
the player to retain the original. Identity and selection stay fixed by
default. `reselect: true` repeats active `drop`/`keep` steps and selection.
A die operation targeting a variable-size binding with zero matched dice is a
no-op. A targetless
`rerollAll` replaces the initial roll using its plan, including pre-roll
contributions, without charging again or repeating prerequisite checks.

Under `rolemodel.context.roll`, each binding exposes `<id>.results` and,
for a single die, `<id>.result`, `<id>.naturalResult`, `<id>.faces`,
`<id>.position` and `<id>.id`. Read `total` after rolling and `outcome`
after classification. Character and progression levels refer to
the root. Outcome `emits` dispatch to the root in declaration order with
the final roll context. A zero total does not waive costs.

In [operations.mjs](src/operations.mjs), use `startOperation(doc, actor, id)`
for a roll. Pass a map keyed by the returned choice keys to `preview` or
`advance`. A selected value is `true`, or the chosen face for
a die operation with `input: true`. Advance through all three stages. Only the completed
stage's `preview().propose(decide)` resolves the final event chain.
Commit the resulting proposal once. The lower-level `proposeUse` alone
does not classify a roll or settle contributions.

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

#### Set resources

A resource whose `currentValueRef` has `valueType: "set"` tracks distinct
string items. It MUST start `empty`, omit `capacityPolicy` and `dice`,
and (when bounded) use an integer `maximumValueRef`; invalid contracts or
stored non-string/duplicate items emit `resource.set`. Projections expose
the items array as `items` and its length as `current` (so watched
`increase`, `decrease`, `empty` and `full` events work on cardinality).
Capability `gains` and `costs` accept a single string or a list of
strings, unioning additions and removing spent items while enforcing any
`maximum`. An event response targeting a set resource clears it to `[]`
when `amount` is omitted, or adds a string/list when supplied. A
`resourceAction` supports `add`, `subtract`, `set` and `clear` (not
`restore`).

### Resource operations and corrections

A granted capability with `resourceAction` appears beside the pool named
by `resourceRef` unless `presentation.placement` is `group`, which keeps
it in its activation group. A numeric pool alone implies no player actions. The host
collects the declared `inputs` and previews the entire proposal before
committing. Integer inputs may specify a die size via `facesRef`. Other
inputs are booleans, enumerations, selections of held dice by ID, or
repeatable components with amount, type, source and tags.

Active definitions supply resource-stage hooks through the same
`contributions` array, distinguished by the presence of `value`. A
resource-stage contribution targets an `actionRef` or compatible
`protocolRef` and a `stage` declared in the target `resourceAction.stages`
(for `protocolRef`, if conforming capabilities exist, at least one MUST
declare that stage). It cannot combine `value` with roll fields
(`adjustment`, `bonus`, `extraDice`, `check`, `dieOperations`). An optional
`input` uses the `actionField` contract and requires non-`automatic`
participation. Evaluate eligibility (`condition`) against the initial actor.
Optional entries require explicit selection, `group` enforces mutually
exclusive choices (and is required for `participation: "required"`), and
`costs` charges active numeric resource pools (owner pools via
`rolemodel.context.owner.*`; dice pools cannot be charged via numeric
`costs` and fail with `contribution.cost`). Resource-stage contributions and
their `useRef` capabilities resolve on the acting subject. Apply stages in
declaration order,
processing `each` component before any `total` stages. Within a stage use
active definition order and then declaration order. Apply a contribution's
`value` only where its `when` passes, flooring negative results at zero.

A `selection` input references a stored dice pool via `resourceRef`.
The host supplies distinct held IDs within the declared bounds (minimum
one by default). Reading the selection leaves the pool intact. Its
`rolemodel.context.operation.<inputId>.results` contains the corresponding
face values in selection order. To spend the selection, declare a change
with `operation: "remove"`, the same `resourceRef` and the local `inputId`.
Reject stale, duplicate or already removed items. A conditional removal
can leave the selected dice intact.

A capability's `trigger` is descriptive text only. To hook a capability
into a resource action or roll, declare a `contributions` entry specifying
`useRef` to invoke a local or owner resource or cost capability in the same
transaction. On the capability itself, JSON and YAML accept `useRef: "self"`,
which expands to the enclosing definition's ID and compacts back to `self`.
Similarly, `on[].resourceRef` accepts `"self"` to refer to the enclosing
definition's ID in both JSON and YAML.
Self-targeting `useRef` contributions are omitted from available choices
when the enclosing capability is unavailable; external `useRef`
contributions remain visible as unavailable.

Collect the invoked action's inputs under its own names. Execute its
costs and changes once, evaluate its outputs, and expose them in effect
formulas (`value`, `when`, `bonus`, `adjustment`, `extraDice`, and
`dieOperations[].value` — not in `condition`, `check`, or `costs`) as
`rolemodel.context.use.outputs.<name>` (shorthand `$use.outputs.<name>`).
Project all changes and events in the parent proposal. Applying commits the
entire proposal. Cancelling discards it. The reference implementation
supports local actions without nested stages, forbids `actionRef` matching
`useRef`, and forbids combining `useRef` inputs with `input`, `automatic`
participation, `components` inputs or `facesRef` inputs.

Expressions can read `rolemodel.context.operation.<inputId>`. Reserved
names are `value` (amount being updated), `selection` (the contribution's
input) and `total` (sum after component stages, then updated total).
Component contributions can read `rolemodel.context.item.<field>`
(shorthand `$item.<field>`).

Semantic validation reports `contribution.group`, `contribution.use`,
`contribution.nested`, `contribution.inputs`, `contribution.output`,
`contribution.kind`, `contribution.stage`, `contribution.target`,
`contribution.input`, `contribution.cost`, `check.timing`,
`roll.adjustment` and `roll.timing` for invalid contribution contracts.
Apply conditional `changes` in order using set, add, subtract, restore,
clear or remove. Clamp to pool bounds. In changes and named `outputs`,
`rolemodel.context.before.<valueId>` reads the starting value and
`rolemodel.context.after.<valueId>` reads a staged write or the starting
value. Resolve event responses and derived consequences for the preview.
Cancelling consumes nothing.

A host may offer a distinct correction control for a live pool. Reject
out-of-range values, invalid faces and duplicate die IDs. Recalculate
derived values and capacity limits without firing gameplay events.

### Dice input

A host may supply digital or physical faces for any requested batch.
Validate the count and every integer face in the inclusive range 1 through
the die size. Use the same rules for keeping dice, bonuses and outcomes.
Request follow-up dice only when needed, retaining preceding results.
A `beforeRoll` contribution can declare a `check` with a die size, target,
modifier, adjustment, optional natural extremes and a failure event.
Rolling preferences belong to the host and stay outside character files.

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
`appendAll` appends a list's individual elements to another list, and
`removeAll` removes all elements contained in a collection (a no-op when
empty). A `rolledDie` in a roll contributes its stored result each time.

### Addressable properties

The [protocol property contract](#protocol-properties-and-derived-ranks)
determines which bindings can be modified. Only value properties participate
in calculations. Capability projections provide each such property's
value and reference for inspection. An unresolved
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

Event responses can read `$roll.extra.<contribution-id>` for the sum of
extra dice rolled at `afterOutcome` by contributions with that ID. The
value is zero when none were rolled. An outcome that zeroes the attack
total leaves these dice available for separate effects such as recoil.
Use a namespaced contribution ID when unrelated effects must stay separate.

An `event` is a system-defined occurrence. An active definition MAY supply
an ordered `on` array. Each entry identifies an `eventRef`, an optional
boolean expression `condition` and exactly one response.

| Field | Response |
|---|---|
| `resourceRef` | Reset the active pool to its maximum (zero for counters), or add a signed expression `amount` and clamp to its bounds. |
| `emitRef` | Enqueue another event. |
| `startRef` | Activate or restart an effect on this subject. |
| `endRef` | Remove a previously started effect. |
| `offerRef` | Offer a particular capability as an optional sub-action. |
| `offer` | Offer a sub-action by reference or filter using the ordinary sub-action contract. |

An `offer` is always optional. Its `prompt` can explain eligibility to the
player. With `activationCost: included`, accepting waives the activation
price while preserving other costs and attack accounting. The host can
skip without cancelling the parent operation.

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
