# Nimble rules pack for Rolemodel

Rolemodel is independent of Nimble. The Nimble 3rd Party Creator License
covers the Nimble-specific rules and content in the bundled pack and examples.
It does not cover the Rolemodel specification, core libraries or SPA.
Each rules source carries its own licence and attribution in exported files.

The Nimble rules pack is an independent product published under the
[Nimble 3rd Party Creator License](https://nimblerpg.com/pages/creators).
Nimble © Nimble Co.

## Run the pack

Run the following commands from the pack directory. The development tools
use a Rolemodel checkout with its dependencies installed via `npm ci`.
They find the checkout two directories up by default. For a separate
repository, set `ROLEMODEL_ROOT` to the absolute path of that checkout.

```sh
npm start
npm test
npm run test:browser
```

The preview prefers the ignored `local.rolemodel.json` when present and
otherwise uses [the Berserker sample](sample.rolemodel.json).
Use `ROLEMODEL_SAMPLE=1 npm start` to force the sample.
Both JSON files can also be opened directly in any compatible reader.

Open [the local SPA](http://127.0.0.1:4173). Select **New character** under Nimble. Choose a class, origins and stat
array, assign four skill points, then name the character and review equipment.
**View class progression** compares class and subclass features through level 20.
**Plan a level** saves a choice for any future character level. **Level up**
confirms only the next level.
Record the higher of two physical hit-die rolls. The app leaves current HP
unchanged on advancement. Characters are stored in this browser on save.
Export JSON for an independent copy. Importing an older revision prompts
before replacing a saved character.

### YAML rules

The hand-authored core rules live under `rules/` as YAML modules:
[core.yaml](rules/core.yaml), [hero.yaml](rules/hero.yaml),
[health.yaml](rules/health.yaml), [actions.yaml](rules/actions.yaml),
[combat.yaml](rules/combat.yaml), [weapons.yaml](rules/weapons.yaml),
[equipment.yaml](rules/equipment.yaml),
[monster.yaml](rules/monster.yaml), [berserker.yaml](rules/berserker.yaml),
[class-features.yaml](rules/class-features.yaml),
and fixed trait data in [traits.yaml](rules/traits.yaml). Both imports compile
them with Rolemodel's authoring tools. The named per-die reduction keeps the
calculation available for inspection and modification. The Berserker feature
still controls who receives the capability.

### Heroes and standard monsters

The builder assigns [Hero](rules/hero.yaml) to each new player character.
Hero grants its own actions, reactions, pools and conditions. The importer
adds skill calculations, language choices and combat mechanics to that type.
The system supplies creation settings, mechanic categories and common
encounter events.

[Standard Monster](rules/monster.yaml) follows the GM Guide, pp. 23–24.
Use `nimble.monster` alongside the monster's own stat-block type.
The default Speed is 6. A monster may spend its attack to move again, or
spend either movement or attack to retry a save. Start turn refreshes both
allowances. The target DC comes from the effect being resisted.

Give a stat-block attack the activation `nimble.activation.monster` and
`conformsTo: [nimble.protocol.spendsMonsterAttack]` to consume the same
attack allowance. Each monster instance tracks its own uses. Hero reactions,
wounds and equipment do not apply. The standard type supplies turn rules
only. HP, armor, special actions and exceptions belong to the stat block.
The player builder does not create monsters.

### Default hero actions and reactions

The pack follows Core Rules v1.0, pp. 8–15 and 32–35. It keeps the first printing's
DCs, Help, Interpose and unarmed damage. It uses the publisher's
[clarifications](https://nimblerpg.com/blogs/news/core-rules-reprint-full-changelog)
for movement while grappling and end-of-turn reaction resets.

- **Move** uses Speed, halved in difficult terrain. A simple **Free Action**
  has a separate once-per-turn allowance.
- **Assess** uses a DC 12 check. Pick a purpose and a relevant skill. Each skill
  is available once per encounter, including failed attempts. The GM answers
  questions and players apply target-specific Primary Die changes.
- **Hide** uses a DC 15 Stealth check. **Hide in Full Cover** skips the roll.
  Hidden adds advantage to the next attack roll. After a hit, use **Remain
  Hidden** only for an unseen kill.
- **Grapple** uses your selected STR or DEX to set the DC. Target size determines
  who gains which condition on a failed save. The target resolves its own save.
- **Unarmed Strike** uses a d4 to test for a hit and deals 1 + STR before
  extra damage. Its opportunity attack shares the melee weapons' reaction pool.
- **Interpose** can redirect a hit within two spaces. To also **Defend**, choose
  Defend in **Take Damage**. Armor starts at DEX plus modifiers. Enter the actual
  total when wearing armor. Equipment rules can set the base and extra action cost.
- **Help** grants one ally advantage. Select it once on the receiving attack
  or skill check. The GM decides whether the assistance is possible.

Spellcasting depends on access to specific spells, class features or items.
The system does not grant a generic spell to every hero.

### Inventory and equipment

[Equipment rules](rules/equipment.yaml) separate what an owner can do from
what an item supports. Hero implements both InventoryHolder and EquipmentUser.
A chest can implement just InventoryHolder and define `nimble.inventory.slots`.
A monster stat block can supply EquipmentUser and `nimble.hands` without
granting an inventory. Its attacks still come from the stat block.

| Item protocol | Relationship | Owner protocol | Capacity |
| --- | --- | --- | --- |
| Portable | `nimble.carriedBy` | InventoryHolder | Inventory slots |
| Equippable | `nimble.equippedBy` | EquipmentUser | None |
| Handheld (also Equippable) | `nimble.heldBy` | EquipmentUser | Hands |

**Carry** counts an owned item against inventory slots. **Stop carrying**
releases the slots and keeps the item on the sheet. Carrying does not
activate equipment. **Equip** and **Unequip** control attachments independently.
Starting equipment begins unequipped and uncounted. To track a weapon in both
capacities, choose Carry and Equip. The pack counts each loose gear entry as
one slot by default, and a two-handed weapon as two. The system can override
`nimble.inventory.slotsRequired` independently of `nimble.handsRequired`.

### Weapon actions

Choose **Equip** in Equipment, then **Attack · Battleaxe** in Actions.
Expand Damage to inspect the bonus. Close the dialog to cancel without
spending an action. Handheld reserves one hand and TwoHanded increases
that to two. Daggers and hand axes also grant Throw. Armor, weapon traits
and equipment swap costs still need table rulings.

**Equipment** shows ammunition on each item, even when unequipped.
A confirmed shot uses one unit, including on a miss. Javelins start in
stacks of four. For games that track ammunition, this pack uses a default
capacity of 20 arrows per shortbow and 20 stones per sling. These two
quantities are prototype choices. Use **Restock** to add recovered or
purchased ammunition and **⋯ → Override value** to correct the count.
A dagger or hand axe can be thrown once before **Recover** is required.
Melee attacks do not spend it. Unequip manually to free the hand.

**Apply** spends the displayed action cost and increments the hero’s
attack counter. Changing weapons or
throwing a weapon keeps the same counter. Each previous attack adds one
disadvantage to the next roll. Grapple instead shows the target’s save
advantage. Stored Fury results are separate from the fresh dice.

For a Rapier with Help, press **Roll 3d4**. Enter physical results from
left to right or roll digitally. The shared advantage plan drops the
lowest die, breaking ties from the left. The Primary selection marks
the leftmost surviving weapon die. Bonus dice remain separate.
Press the next roll button for each critical follow-up, then **Apply**
to spend resources or **Cancel** to discard the operation.

The Primary die determines the outcome. A 1 misses and deals
zero damage. A maximum scores a critical hit, ignores monster armor and
rolls that die again until it stops rolling maximum. A miss still costs
an action and counts toward Rushed Attacks.

Attack advantage is one signed value. Positive values drop the lowest
dice and negative values drop the highest. Use **Advantage** or
**Disadvantage** once per step granted at the table. **Reset** clears
only the situational steps. The roll preview includes the current cost
of a rushed attack and any selected bonuses. These choices expire after
the attack.

Each attack starts with optional bonuses off. Select **Help from an ally**
only if another player used Help. Against a marked quarry, a Hunter may
choose either advantage or extra damage equal to character level.
The Cheat can opt into Vicious Opportunist on a melee hit against a
Distracted target. A changed die can trigger a critical and the automatic
once-per-turn Sneak Attack. The player checks target eligibility. The
prototype does not track other characters' actions or armor.

**End turn** refills Actions, resets attack and reaction uses, and enables
off-turn reactions. Defend, Help, Interpose and Opportunity Attack each
consume one action and one use of that reaction. All melee weapons share
one Opportunity Attack allowance. **Start turn** returns to on-turn actions
without refunding reactions. **Next round** is independent. After Start encounter, use
**Actions → ⋯ → Override value** for your initiative allowance. The pack
starts full and caps actions at one while dying, or two with Enduring Rage.
Timing, valid targets and exceptions in feature text still need table rulings.

Each attack publishes `allowedAttackStats` and `attackStat`. The former
starts with the weapon’s normal stat. A feature can append another stat
with a collection modifier, or replace the list to require another stat.
Damage uses the owner's effective score for the selected stat. The choice
lasts for one use. The bundled weapons retain their original defaults.

[Combat rules](rules/combat.yaml) and [weapon definitions](rules/weapons.yaml)
encode the Core Rules weapon tables
for the nine starting weapon types and the Rapier. The item conforms to Equippable and a
weapon protocol. Its granted capability conforms to Attack and DealsDamage.
Modifiers can select either contract and optionally filter by the source
weapon. Non-weapon starting gear remains descriptive.

## Refresh the catalogue

Run `npm run import` after updating the books or converter. Set `NIMBLE_BOOKS`
to the directory containing `core/ancestries.json`, `core/backgrounds.json`,
`heroes/classes.json` and `heroes/subclasses.json`. By default the importer
uses `_references/nimble/json/official` in the Rolemodel checkout.
It validates the generated ruleset before writing `local.rolemodel.json`.
Restart the preview to load changes. To regenerate the checked-in sample
use `ROLEMODEL_SAMPLE=1 npm run import`.

The full ruleset and exported characters include the local catalogue.
Check the included source material before sharing.

This prototype tracks level HP, training, stat increases, subclasses, selected
ability lists, five classes’ mana pools and Berserker Fury. Record spells, alternative gear,
boons and other unmodelled choices in notes. Situational effects that depend on the table or other
characters still require manual adjudication.

## Advancement planning

[Hero rules](rules/hero.yaml) declare the Class and Subclass protocols.
A subclass is a progression whose rank follows its selected class. A
homebrew module can join the Berserker path choice by declaring
`conformsTo: [Subclass]` and `subclassOf: nimble.hero.berserker`.
Give it a unique ID and its own milestones. The importer and builder
discover candidates from the loaded definitions.

For example, start as a level 3 Berserker. Choose **Plan a level**, set
**Character level** to 5, select **Commander** and save. Leave the HP roll
and skill pending if desired. Level 4 remains undecided. The level 5 preview
shows Berserker 3 and Commander 1. Opening **View class progression** lets
you explore another class or subclass without changing this plan.

Nimble multiclassing is an optional rule for the GM to allow. Each class
advances independently and uses its own hit die and subclass milestones.
The prototype treats caster mana pools independently. Shared resources,
equipment proficiency and save interactions across classes need GM review.
If you also choose Commander at level 4, the app keeps the original level 5
pin, flags the conflict and omits that step's benefits. Edit the pin or change
the earlier choice to resolve it. **Clear** only removes the chosen future step.

## Examples

The [example character](examples/valid/nimble-berserker.rolemodel.json)
has expected projections in `examples/conformance`. The earlier
[experiments](examples/legacy/) are preserved as text.

### Character sheet mechanics

The importer declares the sheet groups in the Nimble system definition.
It translates explicit action and reaction prefixes, common frequency
annotations and selected fixed mana costs into grants on features and
options. Rage grants the Fury Dice pool and a once-per-turn action.
The sheet also groups selected passive features and ancestry bonuses.

Rage previews a roll before Apply. Each held die shows its size and result.
Attack reuses these results when the selected attack stat is STR.
With **That all you got?!** and dice available, **Take Damage** offers
**Spend Fury Dice**. Check it and select one or more dice. Applying spends
those dice and resolves the hit together. Use the standalone button when
tracking damage separately. Both paths use the same reduction and cost.
When the pool overflows, choose which dice to keep.
The suggested selections keep the highest rolls and spend the lowest.

Start turn adds a free die while Raging from level 2. End encounter, Safe
rest and dropping to zero HP (before level 18) clear Rage. Use End Rage
after a round without attacking or Raging. That timing and specialised
subclass interactions remain manual.

Coverage is partial. Players still check triggers, resolve rolls and targets,
and track any costs or additional limits described only in the rules text.
Unclassified text stays in Features & choices.

### Health and dice input

Use **Take Damage** once per hit. Add a row for each damage type and
mark critical hits. Stormborn halves Lightning damage per row, rounding
down. Defend requires the player to enter total Armor. Temporary HP
absorbs remaining damage first. Preview changes before confirming.
Dropping to zero HP adds a Wound. Another hit while Dying adds two
Wounds, or three for a critical, before applicable reductions.

**Heal**, **Restore HP** and **Spend Hit Die** update HP and the derived
Dying condition. Weapon attacks while Dying include a STR save unless
exempt. Resolve spellcasting saves, revival and unmodelled exceptions
at the table. Use **⋯ → Override value** for corrections only. It bypasses
events such as gaining a Wound on dropping to zero HP.

In **Settings**, choose Digital (initial default), Manual or Ask each time.
The preference stays in this browser. The dropdown on a roll changes
only that operation. Enter physical results one die at a time before
modifiers. The sheet requests extra dice as needed.

### Events and owned resources

Rolemodel 0.2 models limited abilities as ordinary resource costs. The
sheet offers the events used by the current character, and previews
their changes before applying them. Starting and ending an encounter
controls the In combat effect. Each event is independent unless the
pack supplies a response linking it to another event.

Coordinated Strike spends both a round use and a longer-lived reserve.
Next round restores the former. Safe rest restores the latter. Survey
the Battlefield adds a response to Roll initiative at Vanguard level 11
that replenishes one reserve use. Draconic Heritage recovers on a gained
Wound or Safe Rest. Optimistic recovers when healing reaches maximum HP.

### Origins, languages and recovery

The pack declares Languages as a feature group. Common comes from the
system. Ancestry language grants check effective INT, while Raised by
Goblins and the class feature Thieves' Cant grant languages independently.
Each positive point of INT opens an optional selection in Details, up to
the number of additional languages in the catalogue. Already granted
languages are excluded. An inactive choice stays in the file.

The importer applies the fixed effects listed in [rules/traits.yaml](rules/traits.yaml).
A Dwarf gains Stout, giving two additional Hit Dice, one additional
maximum Wound and a Speed penalty of one. Back Out of Retirement offsets
that Wound bonus. Armor modifier reports adjustments only. Equipment,
temporary conditions, nearby allies and other situational effects still
require manual adjudication.

Safe Rest proposes refilling HP, Hit Dice and mana and healing one Wound.
The player confirms the proposal. The reference for these defaults is
the local Core Rules, particularly character creation, Hit Dice, movement
and resting.

## Definition names

`nimble.hero` contains the class progressions. Each progression contains its
own choices, features and subclass options. For example, Mountainheart is
`nimble.hero.berserker.mountainheart`. The Berserker's `Rage` and
`SpendFuryDice` capabilities share `nimble.hero.berserker.furyDice`.
Its current dice are stored at `nimble.hero.berserker.furyDice.current`.
Standard monsters use `nimble.monster`. A definition's location gives it a
name and scope. The existing grants and selections control activation.

These IDs replace the older class, Hero, Monster and Fury IDs. Rebuild
dependent homebrew against the new IDs before combining it with this pack.
Older self-contained characters keep their original rules.
