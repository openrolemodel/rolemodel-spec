// Core Rules v1.0, pp. 8–15. These are hero grants, independent of class and gear.
export function defineHeroicActions({
  define,
  core,
  system,
  value,
  pool,
  grant,
  limitedUse,
  skills,
  skillId,
  ref,
  lit,
  op,
  derive,
  turn,
  encounter,
  rest,
}) {
  function action(id, name, trigger, body = {}, mode = "action") {
    const { capability, ...fields } = body;
    const cap = define(
      "nimble.action." + id,
      "capability",
      name,
      {
        ...fields,
        capability: { activation: "nimble.activation." + mode, trigger, ...capability },
      },
      core,
    );
    system.mechanics.push(grant(cap.id));
    return cap;
  }
  const choose = (condition, whenTrue, whenFalse) => ({
    kind: "conditional",
    condition,
    whenTrue,
    whenFalse,
  });
  const choice = (id, name, options) => {
    value(id + ".options", name + " options", undefined, { valueType: "list", default: options });
    value(id, name, undefined, { valueType: "enum", selectFromRef: id + ".options" });
    return id;
  };
  const eq = (id, option) => op("equal", ref(id), lit(option));
  const terrain = choice("nimble.move.terrain", "Terrain", ["Normal", "Difficult or climbing"]);
  value("nimble.move.distance", "Spaces", { hidden: true }, { valueType: "number" });
  action("move", "Move", "Move up to your Speed. You can split movement around other actions.", {
    rulesText:
      "You can Move more than once per turn. You can pass through allies. Enemy spaces, difficult terrain and climbing cost double movement. Finish in an unoccupied space.",
    propertyRefs: { terrain, distance: "nimble.move.distance" },
    mechanics: [
      derive(
        "nimble.move.distance",
        choose(eq(terrain, "Normal"), ref("nimble.speed"), op("divide", ref("nimble.speed"), lit(2))),
      ),
    ],
  });
  const free = action(
    "free",
    "Free Action",
    "Perform one simple task on your turn.",
    {
      rulesText:
        "For example, open an unlocked door, shout a short phrase, drop an item or end concentration.",
    },
    "freeAction",
  );
  limitedUse(free, lit(1), [turn, encounter]);

  // Core Rules p. 33. Worn armor can replace the unarmored base and add a proficiency cost.
  value("nimble.armor.base", "Base Armor");
  value("nimble.armor.total", "Armor");
  value("nimble.armor.extraCost", "Extra actions to Defend", undefined, { default: 0 });
  system.mechanics.push(
    derive("nimble.armor.base", ref("nimble.stat.DEX")),
    derive(
      "nimble.armor.total",
      op("max", lit(0), op("add", ref("nimble.armor.base"), ref("nimble.armor.adjustment"))),
    ),
  );
  action(
    "defend",
    "Defend",
    "Reduce damage from one attack by your Armor.",
    {
      propertyRefs: { armor: "nimble.armor.total" },
      capability: { costs: { "nimble.actions.current": ref("nimble.armor.extraCost") } },
      rulesText:
        "Select Defend in **Take Damage** to reduce damage and spend the reaction together. The GM may rule that some damage bypasses Armor, such as psychic damage or certain area effects. Wearing armor without proficiency costs one additional action.",
    },
    "reaction",
  );
  value("nimble.interpose.range", "Maximum distance", undefined, { default: 2 });
  action(
    "interpose",
    "Interpose",
    "When a creature within 2 spaces would be hit, take its place as the target.",
    {
      propertyRefs: { distance: "nimble.interpose.range" },
      rulesText:
        "Enter the creature’s space and move it to an adjacent space of your choice. You can also Defend against the attack if you have an action and your Defend reaction available.",
    },
    "reaction",
  );
  value("nimble.help.advantage", "Ally’s advantage", undefined, { default: 1 });
  action(
    "help",
    "Help",
    "Explain how you can give an ally advantage on a roll.",
    {
      propertyRefs: { advantage: "nimble.help.advantage" },
      rulesText:
        "Only one Help applies to a roll. The GM may grant advantage directly or require a skill check first.",
    },
    "reaction",
  );

  // Skill checks share the advantage plan, but use DC and natural 1/20 outcomes.
  const checkProtocol = "nimble.protocol.skillCheck";
  define(checkProtocol, "protocol", "Skill check", { requiredProperties: ["dc", "check"] }, core);
  const natural = ref("rolemodel.context.roll.primary.result");
  const skillRule = {
    planRef: "nimble.plan.advantage",
    groups: ["base"],
    adjustmentInput: { negative: "Disadvantage", neutral: "Normal roll", positive: "Advantage" },
    bindings: [{ id: "primary", selectionRef: "nimble.selection.primary" }],
    outcomes: [
      { id: "failure", name: "Failure", when: op("equal", natural, lit(1)) },
      {
        id: "success",
        name: "Success",
        when: op(
          "or",
          op("equal", natural, lit(20)),
          op("greaterThanOrEqual", ref("rolemodel.context.roll.total"), ref("rolemodel.context.property.dc")),
        ),
      },
      { id: "below", name: "Failure" },
    ],
  };
  function check(id, name, trigger, dc, modifier, rulesText, successEvent) {
    const key = "nimble." + id;
    const ruleRef = "nimble.roll." + id;
    define(
      ruleRef,
      "rollRule",
      name + " check",
      {
        ...skillRule,
        outcomes: skillRule.outcomes.map((row) =>
          successEvent && row.id === "success" ? { ...row, emits: [successEvent] } : row,
        ),
      },
      core,
    );
    value(key + ".dc", "Difficulty", undefined, { default: dc });
    value(key + ".check", "Skill check", undefined, { valueType: "list" });
    const die = lit({ kind: "dice", count: 1, faces: 20 });
    return action(id, name, trigger, {
      conformsTo: [checkProtocol],
      rulesText,
      propertyRefs: { dc: key + ".dc", check: key + ".check" },
      mechanics: [derive(key + ".check", op("list", op("addDiceModifier", die, modifier)))],
      capability: { roll: { property: "check", label: name, ruleRef } },
    });
  }
  const hideEvent = "nimble.event.hide",
    hiddenEffect = "nimble.effect.hidden";
  define(hideEvent, "event", "Become hidden", { presentation: { hidden: true } }, core);
  const unseen = "nimble.effect.unseenKill";
  const stay = define(
    "nimble.action.remainHidden",
    "capability",
    "Remain Hidden",
    {
      capability: {
        activation: "nimble.activation.triggered",
        trigger: "Only if the attack killed the target and no other enemy saw you.",
        emits: [hideEvent],
      },
    },
    core,
  );
  define(
    unseen,
    "effect",
    "Check for an unseen kill",
    {
      mechanics: [grant(stay.id)],
      on: [
        hideEvent,
        "nimble.event.hit",
        "nimble.event.miss",
        "nimble.event.turnEnd",
        turn,
        "nimble.event.encounterEnd",
        rest,
      ].map((eventRef) => ({ eventRef, endRef: unseen })),
    },
    core,
  );
  define(
    hiddenEffect,
    "effect",
    "Hidden",
    {
      contributions: [
        {
          id: "hidden",
          name: "Hidden",
          protocolRef: "nimble.protocol.attack",
          timing: "beforeRoll",
          participation: "automatic",
          adjustment: lit(1),
        },
      ],
      on: [
        { eventRef: "nimble.event.hit", startRef: unseen },
        ...["nimble.event.hit", "nimble.event.miss", "nimble.event.encounterEnd", rest].map((eventRef) => ({
          eventRef,
          endRef: hiddenEffect,
        })),
      ],
    },
    core,
  );
  system.on.push({ eventRef: hideEvent, startRef: hiddenEffect });
  const hidden =
    "Your first attack while hidden has advantage, then reveals you unless it kills the target and no other enemy can see you.";
  check(
    "hide",
    "Hide",
    "You need Cover from the creatures you hide from.",
    15,
    ref(skillId("Stealth")),
    "On a successful Stealth check, you become hidden. " + hidden,
    hideEvent,
  );
  action("hideFull", "Hide in Full Cover", "With Full Cover, you hide automatically.", {
    rulesText: hidden,
    capability: { emits: [hideEvent] },
  });

  const names = Object.keys(skills);
  const skill = choice("nimble.assess.skill", "Skill", names);
  const effects = {
    "Ask a Question": "The GM answers honestly about an enemy, your surroundings or the story.",
    "Create an Opening": "Add 1 to the next Primary Die rolled against the target this round.",
    "Anticipate Danger": "Subtract 1 from every Primary Die rolled against you this round.",
  };
  const intent = choice("nimble.assess.intent", "Purpose", Object.keys(effects));
  const lookup = (id, entries) => ({ kind: "lookup", input: ref(id), cases: Object.fromEntries(entries) });
  const assess = check(
    "assess",
    "Assess",
    "Choose a purpose and a skill that fits the situation.",
    12,
    lookup(
      skill,
      names.map((s) => [s, ref(skillId(s))]),
    ),
    "You can attempt Assess only once per skill each encounter, even if the check fails.",
  );
  value("nimble.assess.effect", "On success", undefined, { valueType: "enum" });
  assess.propertyRefs = { intent, skill, ...assess.propertyRefs, effect: "nimble.assess.effect" };
  assess.mechanics.push(
    derive(
      "nimble.assess.effect",
      lookup(
        intent,
        Object.entries(effects).map(([key, text]) => [key, lit(text)]),
      ),
    ),
  );
  const remaining = names.map((s) => ref("nimble.assess." + s + ".current"));
  const available = op("greaterThan", op("add", ...remaining), lit(0));
  assess.capability.availability = available;

  assess.capability.costs = {};
  for (const s of names) {
    const id = "nimble.assess." + s;
    pool(id, "Assess with " + s, "maximum", [encounter, "nimble.event.encounterEnd", rest], "hidden");
    value(id + ".current", "Assess with " + s);
    value(id + ".maximum", "Assess uses with " + s, undefined, { default: 1 });
    assess.mechanics.push(grant(id), {
      kind: "modify",
      targetValueRef: skill + ".options",
      phase: "collection",
      operation: "remove",
      priority: 1,
      condition: op("and", available, eq(id + ".current", 0)),
      value: lit(s),
    });
    assess.capability.costs[id + ".current"] = choose(eq(skill, s), lit(1), lit(0));
  }
}
