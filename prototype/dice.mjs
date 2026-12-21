import { requestDice } from "../src/rolls.mjs";
import { esc, dieFace } from "./views.mjs";

// Preview with suggested selections. Reuse the exact rolls on commit.
export function dicePrompt(defs, plan, provider = Math.random) {
  const rolls = {},
    prompts = [];
  function prepare(form) {
    let index = 0;
    return plan(({ operation, ref, count, dice, faces, minimum }) => {
      const name = "dice." + index++;
      const title = esc(defs[ref].name);
      if (operation === "roll") {
        rolls[name] ??= requestDice(provider, faces, count, "store", defs[ref].name).map((result) => ({
          id: "die." + crypto.randomUUID(),
          faces,
          result: Math.max(minimum, result),
        }));
        if (!form)
          prompts.push(
            `<h3>${title} · Rolled</h3><div class="held-dice">${rolls[name].map(dieFace).join("")}</div>`,
          );
        return rolls[name];
      }
      if (form) return form.getAll(name);
      const keep = operation === "keep";
      const selected = dice
        .slice()
        .sort((a, b) => (keep ? b.result - a.result : a.result - b.result))
        .slice(0, count)
        .map((d) => d.id);
      prompts.push(`<fieldset class="dice-picker"><legend>${title} · ${keep ? "Keep" : "Spend"} ${count}</legend>
        <div class="held-dice">${dice.map((d, i) => `<label><input type="${count === 1 ? "radio" : "checkbox"}" name="${name}" value="${esc(d.id)}" aria-label="Die ${i + 1}, rolled ${d.result}" ${selected.includes(d.id) ? "checked" : ""}>${dieFace(d)}</label>`).join("")}</div></fieldset>`);
      return selected;
    });
  }
  const proposal = prepare();
  return {
    proposal,
    rolled: Object.keys(rolls).length > 0,
    html: prompts.join(""),
    confirm: (form) => (prompts.length ? prepare(form) : proposal),
  };
}
