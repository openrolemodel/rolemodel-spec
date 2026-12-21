import { groupsHtml } from "./operations.mjs";
import { esc } from "./views.mjs";
import { requestDice } from "../src/rolls.mjs";

const key = "rolemodel.dice.method";
const methods = { digital: "Digital", manual: "Manual", ask: "Ask each time" };
export function preferred() {
  try {
    const saved = localStorage.getItem(key);
    if (Object.hasOwn(methods, saved)) return saved;
  } catch {}
  return "digital";
}
export function picker(method = preferred(), label = "Rolling method", ask = true, name = "rollMethod") {
  return `<select class="roll-method" name="${name}" aria-label="${label}">${Object.entries(methods)
    .filter(([id]) => ask || id !== "ask")
    .map(([id, name]) => `<option value="${id}" ${method === id ? "selected" : ""}>${name}</option>`)
    .join("")}</select>`;
}
export function settings(modal) {
  modal(
    "Settings",
    `<label>Default rolling method${picker(preferred(), "Default rolling method")}</label>
 <p>Digital rolls dice for you. Manual lets you enter each physical die. Ask each time lets you decide when a roll is needed.</p>
 <small>Saved on this device for all characters. Changing the method on a roll applies only to that operation.</small>`,
    (form) => localStorage.setItem(key, form.get("rollMethod")),
    "Save settings",
    true,
  );
}

// Assign the physical positions once, before any keep/drop decision.
// Replay the ordered faces verbatim, including when subsequent groups use another method.
function digital(faces, count) {
  const values = requestDice(Math.random, faces, count);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [values[i], values[j]] = [values[j], values[i]];
  }
  return values;
}

class PendingDice extends Error {
  constructor(request) {
    super("Dice required");
    this.request = request;
  }
}
// Replay only the pure planning step, retaining each accepted request in order.
export function withDice(modal, method, plan, finish, firstPressed = false, previous = "") {
  const answers = [];
  function attempt() {
    let cursor = 0,
      progress = "";
    const provider = {
      choose(request) {
        const i = cursor++;
        if (answers[i]) return answers[i];
        throw new PendingDice({ ...request, purpose: "choice" });
      },
      progress(parts) {
        progress = groupsHtml(parts);
      },
      request(request) {
        const i = cursor++;
        if (answers[i]) return answers[i];
        if (!firstPressed || i > 0 || method !== "digital") throw new PendingDice(request);
        return (answers[i] = digital(request.faces, request.count));
      },
    };
    let result;
    try {
      result = plan(provider);
    } catch (error) {
      if (!(error instanceof PendingDice)) throw error;
      if (error.request.purpose === "choice") {
        const { name, before, rolled } = error.request;
        return modal(
          name,
          previous +
            `<fieldset><legend>Choose a result</legend><label><input type="radio" name="keep" value="old" required>Original · ${before}</label><label><input type="radio" name="keep" value="new" required>Reroll · ${rolled}</label></fieldset>`,
          (form) => {
            answers.push(form.get("keep"));
            attempt();
          },
          "Keep result",
          true,
        );
      }
      const { faces, count, label, purpose } = error.request;
      const title = { reroll: "Reroll", draw: "Extra roll", store: "Roll dice", roll: "Roll dice" }[purpose];
      const fields = Array.from(
        { length: count },
        (_, i) =>
          `<label>Die ${i + 1} · d${faces}<input name="face" type="number" inputmode="numeric" min="1" max="${faces}" step="1" required></label>`,
      ).join("");
      const earlier = answers
        .filter(Array.isArray)
        .map((a) => a.join(", "))
        .join(" · ");
      modal(
        title,
        `${progress || previous}<p>${esc(label ?? "")} · ${count}d${faces}</p>
    ${earlier && !progress ? `<small>Previous results · ${esc(earlier)}</small>` : ""}
    <label>Rolling method${picker(method === "ask" ? "digital" : method, "Rolling method", false)}</label>
    <fieldset class="manual-faces"><legend>Enter dice from left to right</legend>${fields}</fieldset>`,
        (form) => {
          const values =
            form.get("rollMethod") === "digital" ? digital(faces, count) : form.getAll("face").map(Number);
          answers.push(values);
          try {
            attempt();
          } catch (err) {
            answers.pop();
            throw err;
          }
        },
        "Continue",
        true,
      );
      const dialog = document.querySelector("dialog");
      const sync = () => {
        const auto = dialog.querySelector(".roll-method").value === "digital";
        const fields = dialog.querySelector(".manual-faces");
        fields.disabled = fields.hidden = auto;
        dialog.querySelector(".primary").textContent = auto ? `Roll ${count}d${faces}` : "Confirm results";
        if (!auto) fields.querySelector("input").focus();
      };
      dialog.onchange = ({ target }) => {
        if (target.matches(".roll-method")) sync();
      };
      sync();
      return;
    }
    finish(result);
  }
  attempt();
}
