// Core Rules v1.0, p. 9. Assess uses 10 per-skill once-per-encounter pools.
export function defineAssess({
  define,
  core,
  value,
  pool,
  grant,
  skills,
  skillId,
  ref,
  lit,
  op,
  derive,
  encounter,
  rest,
}) {
  const names = Object.keys(skills);
  const choose = (condition, whenTrue, whenFalse) => ({
    kind: "conditional",
    condition,
    whenTrue,
    whenFalse,
  });
  const eq = (id, option) => op("equal", ref(id), lit(option));
  const skill = "nimble.assess.skill";
  value(skill + ".options", "Skill options", undefined, { valueType: "list", default: names });
  value(skill, "Skill", undefined, { valueType: "enum", selectFromRef: skill + ".options" });
  const effects = {
    "Ask a Question": "The GM answers honestly about an enemy, your surroundings or the story.",
    "Create an Opening": "Add 1 to the next Primary Die rolled against the target this round.",
    "Anticipate Danger": "Subtract 1 from every Primary Die rolled against you this round.",
  };
  const intent = "nimble.assess.intent";
  const lookup = (id, entries) => ({ kind: "lookup", input: ref(id), cases: Object.fromEntries(entries) });
  const die = lit({ kind: "dice", count: 1, faces: 20 });
  const remaining = names.map((s) => ref("nimble.assess." + s + ".current"));
  const available = op("greaterThan", op("add", ...remaining), lit(0));
  const assess = define(
    "nimble.action.assess",
    "capability",
    "Assess",
    {
      conformsTo: ["nimble.protocol.skillCheck"],
      rulesText: "You can attempt Assess only once per skill each encounter, even if the check fails.",
      propertyRefs: { intent, skill, dc: "nimble.assess.dc", check: "nimble.assess.check", effect: "nimble.assess.effect" },
      mechanics: [
        derive(
          "nimble.assess.check",
          op(
            "list",
            op(
              "addDiceModifier",
              die,
              lookup(
                skill,
                names.map((s) => [s, ref(skillId(s))]),
              ),
            ),
          ),
        ),
        derive(
          "nimble.assess.effect",
          lookup(
            intent,
            Object.entries(effects).map(([key, text]) => [key, lit(text)]),
          ),
        ),
      ],
      capability: {
        activation: "nimble.activation.action",
        trigger: "Choose a purpose and a skill that fits the situation.",
        availability: available,
        costs: {},
        roll: { property: "check", label: "Assess", ruleRef: "nimble.roll.assess" },
      },
    },
    core,
  );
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
