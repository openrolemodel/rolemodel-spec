import { dicePrompt } from "./dice.mjs";
import { settings, picker, preferred, withDice } from "./rolling.mjs";
import { hasRollContract, resolveBindingRef, resolveRollConfig } from "../src/protocols.mjs";
import { startOperation } from "../src/operations.mjs";
import { adjustmentHtml, optionsHtml, resultHtml, updateSelection } from "./operations.mjs";
import { overrideDialog, resourceDialog } from "./resources.mjs";
import { proposeUse, proposeEvent } from "../src/events.mjs";
import { choices, selector, restoreSystems, remember, forget, sameSystem } from "./systems.mjs";
import { catalog } from "./catalog.mjs";
import { installCatalogEntry, installSiteVersion, resolveRemoteSource } from "./remote.mjs";
let bundled = null;
import { diceNames, show as formatValue, rollable, roll } from "./rolls.mjs";
import { calculation, rollInputs } from "./calculations.mjs";
import { markdown } from "./markdown.mjs";
import { icon } from "./art.mjs";

const sameList = (a, b) =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);
const showItems = (xs) => (xs.length ? xs.join(", ") : "None");
import { resolve, applyProposal, instantiate } from "../src/resolver.mjs";
import { mapDocument } from "../src/formula-fields.mjs";
import { fileFormat, parseRolemodel, stringifyRolemodel } from "../src/documents.mjs";
import { equal, validate } from "../src/library.mjs";
import { typed } from "../src/expressions.mjs";
import {
  start,
  describe,
  initializeState,
  primary,
  assignArray,
  chooseTrack,
  addInstance,
  newId,
  selectOptions,
} from "./model.mjs";
import {
  automationNotes,
  wizard,
  sheetView,
  protocolDetails,
  button,
  esc,
  scores,
  select,
} from "./views.mjs";
import { levelForm, progression } from "./planner.mjs";

const $ = (s) => document.querySelector(s);
const main = $("main"),
  dialog = $("dialog");
const storeKey = "rolemodel.characters.v2";
const library = () => {
  try {
    return JSON.parse(localStorage.getItem(storeKey) ?? "{}");
  } catch {
    return {};
  }
};
function report(msg="") {
  const message=$("#message");
  message.classList.remove("diagnostic");
  message.textContent=msg;
}
let system,
  available = [],
  doc,
  model,
  page = 0,
  original,
  preview,
  result;
const current = () => doc.character.build.advancement?.attainedLevel ?? 0;
function render(top = false) {
  if (!doc) return systems();
  result = resolve(doc, { level: preview });
  $("#brand").innerHTML = icon("logo", 36) + "Rolemodel <span>" + esc(model.system.name) + "</span>";
  $("#files").innerHTML =
    (page === null
      ? button("new", icon("plus", 18) + "New character")
      : original
        ? button("cancel", "Cancel edit")
        : "") +
    button("systems", "Systems") +
    button("library", "My characters") +
    button("settings", "Settings") +
    button("json", "View JSON") +
    button("import", icon("open", 20) + "Open file", "outline");
  const notices = model.creation.attribution
    ? [model.creation.attribution]
    : Object.values(doc.rules.sources).map((source) => source.license.attribution);
  $("footer").textContent = notices.length ? "Rules content · " + [...new Set(notices)].join(" · ") : "";
  main.innerHTML =
    page === null
      ? sheetView(doc, model, result, preview === current())
      : wizard(doc, model, result, page, !!original);
  if (top) window.scrollTo(0, 0);
}
function fresh(source) {
  const next = start(source);
  resolve(next);
  system = source;
  doc = next;
  model = describe(doc);
  page = 0;
  preview = original = undefined;
  render(true);
}
function show(next, level, save = true) {
  validate(next);
  resolve(next, { level });
  doc = next;
  model = describe(doc);
  page = null;
  original = undefined;
  preview = level ?? current();
  if (save)
    try {
      localStorage.setItem(storeKey, JSON.stringify({ ...library(), [doc.document.id]: doc }));
    } catch {
      report("Browser storage unavailable or full. Export a file to save your work.");
    }
  render(true);
}
// A portable character with a complete creation profile can seed another build.
function openCharacter(next, saveLocal = true) {
  show(next, undefined, saveLocal);
  system = choices(bundled)
    .map((x) => x.source)
    .find((s) => s.document.systemRef === next.document.systemRef);
  if (!model.creation.steps || (system && sameSystem(system, next))) return;
  system = {
    $schema: next.$schema,
    rolemodelVersion: next.rolemodelVersion,
    document: {
      id: next.document.systemRef + ".library",
      kind: "ruleset",
      systemRef: next.document.systemRef,
    },
    ...(next.aliases && { aliases: next.aliases }),
    rules: next.rules,
  };
}
function save(next, level) {
  show(initializeState(next), level);
}
let dialogActor;
function modal(title, html, submit, action = "Save", cancel = false, method = null) {
  dialogActor = undefined;
  dialog.onchange = dialog.oninput = null;
  dialog.className = "";
  dialog.innerHTML = `<form><div class="row"><h2 id="dialogTitle">${esc(title)}</h2>${button("close", "×", "close", "", 'aria-label="Close"')}</div>${html}<p role="alert"></p>${submit ? `<div class="dialog-actions">${cancel ? button("close", "Cancel", "quiet") : ""}${method ? picker(method) : ""}<button class="primary">${action}</button></div>` : ""}</form>`;
  dialog.querySelector("form").onsubmit = async (e) => {
    e.preventDefault();
    try {
      await submit?.(new FormData(e.target));
      if (dialog.querySelector("form") === e.target) dialog.close();
    } catch (err) {
      dialog.querySelector("[role=alert]").textContent = err.message;
    }
  };
  dialog.showModal();
}
function download(file, format = "json") {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob([stringifyRolemodel(file, format)], { type: "application/" + format }),
  );
  link.download = file.document.id + ".rolemodel." + format;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
function inspect() {
  const portable = mapDocument(doc, true);
  const data = { Character: portable, Inputs: portable.character, Rules: portable.rules, Projection: result };
  modal(
    "View JSON",
    `<div class="actions">${Object.keys(data)
      .map((key) => button("inspect", key, "pill", key))
      .join("")}</div>
 <textarea readonly spellcheck="false" aria-label="Raw JSON"></textarea><div class="actions">${button("copy", "Copy JSON", "primary")}<span role="status"></span></div>`,
  );
  dialog.className = "inspector";
  function view(key) {
    for (const el of dialog.querySelectorAll("[data-do=inspect]"))
      el.setAttribute("aria-pressed", String(el.dataset.key === key));
    dialog.querySelector('[role="status"]').textContent = "";
    const target = dialog.querySelector("textarea");
    target.value = JSON.stringify(data[key], null, 2);
    target.scrollTop = target.scrollLeft = 0;
  }
  for (const el of dialog.querySelectorAll("[data-do=inspect]")) el.onclick = () => view(el.dataset.key);
  dialog.querySelector("[data-do=copy]").onclick = async () => {
    const target = dialog.querySelector("textarea");
    try {
      await navigator.clipboard.writeText(target.value);
      dialog.querySelector('[role="status"]').textContent = "Copied";
    } catch {
      target.select();
      dialog.querySelector('[role="status"]').textContent = "Select Copy in your browser.";
    }
  };
  view("Character");
}
function systems() {
  available = choices(bundled, system);
  $("#brand").innerHTML = icon("logo", 36) + "Rolemodel";
  $("#files").innerHTML =
    (doc ? button("resume", page === null ? "Return to character" : "Resume builder") : "") +
    button("library", "My characters") +
    button("settings", "Settings") +
    button("import", icon("open", 20) + "Open file", "outline");
  main.innerHTML = selector(available, Object.values(library()), catalog);
  $("footer").textContent = [
    ...new Set(available.map(({ source }) => describe(source).creation.attribution).filter(Boolean)),
  ].join(" · ");
  window.scrollTo(0, 0);
}
function showDiagnostic(prefix, err) {
  report(prefix + "\n" + err.message);
  const alert = $("#message");
  alert.classList.add("diagnostic");
  const close = document.createElement("button");
  close.textContent = "Dismiss";
  close.onclick = () => report();
  alert.prepend(close);
  alert.scrollTop = alert.scrollLeft = 0;
}
function loadSystem(source, meta) {
  const previous = choices(bundled).find(
    (item) => item.removable && item.source.document.id === source.document.id,
  );
  const add = async () => {
    const message = await remember(source, meta);
    systems();
    report(message);
  };
  if (bundled && sameSystem(bundled, source)) return systems();
  if (previous && !sameSystem(previous.source, source)) {
    return modal(
      "Replace saved system?",
      "<p>This file has the same ID as a system in your library. Existing characters keep their embedded rules.</p>",
      add,
      "Replace system",
    );
  }
  return add();
}
async function handleRemoteResult(res) {
  if (res.kind === "ruleset") return loadSystem(res.doc, res.meta);
  if (res.index.versions.length === 1) {
    const installed = await installSiteVersion(res.siteUrl, res.index);
    return loadSystem(installed.doc, installed.meta);
  }
  const options = res.index.versions
    .map((v) => {
      const date = v.publishedAt ? ` · ${v.publishedAt.slice(0, 10)}` : "";
      const latest = v.version === res.index.latest ? " (latest)" : "";
      return `<option value="${esc(v.version)}"${v.version === res.index.latest ? " selected" : ""}>${esc(v.version + latest + date)}</option>`;
    })
    .join("");
  return modal(
    "Choose a version",
    `<p>${esc(res.index.title || res.siteUrl)}</p><label>Version<select name="version">${options}</select></label>`,
    async (form) => {
      const installed = await installSiteVersion(res.siteUrl, res.index, form.get("version"));
      await loadSystem(installed.doc, installed.meta);
    },
    "Install version",
    true,
  );
}
function next() {
  const c = doc.character;
  const step = model.steps[page];
  for (const f of step.fields) {
    if (f.kind === "allocation" && f.refs.reduce((n, k) => n + (c.baseValues[k] ?? 0), 0) !== f.points)
      throw new Error("Assign all " + f.points + " points before continuing.");
    if (f.kind === "identity" && !c.identity.displayName.trim()) throw new Error("Enter a character name.");
    if (f.kind === "choice" && result.selectionStatuses[f.choiceRef] === "invalid")
      throw new Error("Complete " + model.defs[f.choiceRef].name + ".");
  }
  for (const el of main.querySelectorAll("input,textarea,select")) if (!el.reportValidity()) return;
  if (page < model.steps.length - 1) {
    page++;
    return render(true);
  }
  const missing = Object.keys(result.decisions).find((k) => result.selectionStatuses[k] === "invalid");
  if (missing) throw new Error("Complete " + model.defs[missing].name + ".");
  c.identity.displayName = c.identity.displayName.trim();
  save(doc);
}
function actorFor(subject) {
  if (dialog.open && subject && dialogActor?.subject === subject) return dialogActor;
  if (!subject || subject === result.subject) return result;
  const actor = result.instances[subject];
  if (!actor) throw new Error("Unknown instance");
  return actor;
}

function rollMessage(value, adjustment, actor, provider) {
  const dice = [value].flat();
  const names = diceNames(model.defs, actorFor(), actor);
  const parts = roll(value, provider, adjustment);
  let message = parts
    .map(({ rolls, discarded, modifier, total, label, held }, index) =>
      held
        ? `${names.get(dice[index]) ?? "Held"} ${label} · ${total}`
        : [
            label,
            "[" + rolls.join(", ") + "]",
            discarded?.length ? "Discarded [" + discarded.join(", ") + "]" : "",
            modifier ? (modifier < 0 ? "− " : "+ ") + Math.abs(modifier) : "",
            "=",
            total,
          ]
            .filter((x) => x !== undefined && x !== "")
            .join(" "),
    )
    .join(" · ");
  if (parts.length > 1) message += " · Total " + parts.reduce((n, p) => n + p.total, 0);
  return message;
}
function advanceRoll(stage, actor, selected, method) {
  withDice(
    modal,
    method,
    (provider) => {
      let next = stage.advance(selected, provider);
      while (
        next.stage !== "complete" &&
        !next.choices.some((c) => c.participation !== "automatic" && c.affordable)
      )
        next = next.advance({}, provider);
      return next;
    },
    (next) => resolveRoll(next, actor, {}, method),
    stage.stage === "beforeRoll",
    stage.parts ? resultHtml(stage, diceNames(model.defs, actorFor(), actor), stage.preview(selected)) : "",
  );
}
function resolveRoll(stage, actor, selected, method) {
  const preview = stage.preview(selected);
  const summary = resultHtml(stage, diceNames(model.defs, actorFor(), actor), preview);
  const title = stage.outcome?.name ?? "Roll result";
  if (stage.stage === "complete") {
    return withDice(
      modal,
      method,
      (provider) => dicePrompt(model.defs, preview.propose, provider),
      ({ html, confirm, proposal }) => {
        const finish = (form) => {
          const next = applyProposal(doc, actor, confirm(form));
          show(next);
        };
        const delta = [
          [actor, proposal],
          [actorFor(), proposal.ownerProposal],
        ]
          .flatMap(([subject, change]) =>
            Object.entries(change?.changes ?? {}).map(([key, n]) => {
              const pool = subject.resources[key];
              if (pool?.items) {
                if (sameList(pool.items, n)) return "";
                return (
                  "<p>" +
                  esc(model.defs[pool.ref].name + " · " + showItems(pool.items) + " → " + showItems(n)) +
                  "</p>"
                );
              }
              const value = Array.isArray(n) ? n.length : n;
              return (
                "<p>" +
                esc(
                  model.defs[pool?.ref ?? key].name +
                    " · " +
                    (pool?.current ?? subject.values[key]) +
                    " → " +
                    value,
                ) +
                "</p>"
              );
            }),
          )
          .join("");
        modal(title, summary + html + delta, finish, "Apply", true);
      },
      false,
      summary,
    );
  }
  modal(
    title,
    summary + optionsHtml(stage, selected, preview),
    (form) => advanceRoll(stage, actor, selected, form.get("rollMethod") ?? method),
    "Continue",
    true,
    method,
  );
  dialog.querySelector(".primary").disabled = preview.required;
  dialog.onchange = ({ target }) => {
    if (target.matches("[data-option]"))
      changeOption(stage, selected, target, (next) =>
        resolveRoll(stage, actor, next, dialog.querySelector(".roll-method").value),
      );
  };
}
function changeOption(stage, selected, target, render) {
  try {
    const next = updateSelection(stage, selected, target);
    render(next);
    [...dialog.querySelectorAll("[data-option]")]
      .find((input) => input.dataset.option === target.dataset.option)
      ?.focus();
  } catch (error) {
    target.checked = Object.hasOwn(selected, target.dataset.option);
    if (target.type === "number") target.value = selected[target.dataset.option] ?? "";
    dialog.querySelector("[role=alert]").textContent = error.message;
  }
}
function action(
  key,
  event,
  manual,
  result = actorFor(),
  selected = {},
  method = preferred(),
  ready,
  situational = 0,
) {
  const { defs } = model;
  const activeProtocols = Object.keys(result.conformances[key] ?? {});
  const spec = defs[key].capability?.roll;
  const isRoll = hasRollContract(defs[key], defs, activeProtocols);
  const props = result.capabilities[key]?.properties;
  const rollSources = {};
  const rollConfig = isRoll
    ? resolveRollConfig(spec ?? {}, defs, activeProtocols, undefined, rollSources)
    : undefined;
  const rollRef = rollConfig?.property
    ? resolveBindingRef(props, defs[key], rollConfig.property, defs, rollSources.property, activeProtocols)?.ref
    : undefined;
  const adjRef = rollConfig?.adjustmentProperty
    ? resolveBindingRef(
        props,
        defs[key],
        rollConfig.adjustmentProperty,
        defs,
        rollSources.adjustmentProperty,
        activeProtocols,
      )?.ref
    : undefined;
  const stage = isRoll ? startOperation(doc, result, key, { situational }) : undefined;
  const preview = stage?.preview(selected);
  if (!stage && !ready)
    return withDice(
      modal,
      method,
      (provider) =>
        dicePrompt(
          defs,
          (decide) =>
            manual ?? (event ? proposeEvent(doc, result, key, decide) : proposeUse(doc, result, key, decide)),
          provider,
        ),
      (answer) => action(key, event, manual, result, selected, method, answer),
    );
  const { proposal, html, confirm } = stage
    ? { proposal: { ...preview.base, ownerProposal: preview.base.owner, log: [] } }
    : ready;
  const commit = (form) => {
    if (stage) return advanceRoll(stage, result, selected, form.get("rollMethod") ?? method);
    show(applyProposal(doc, result, confirm(form)));
  };
  const link = proposal.relationshipChange;
  if (
    link &&
    defs[key].presentation?.placement === "source" &&
    !proposal.ownerProposal &&
    !isRoll &&
    !proposal.events.length &&
    !Object.keys(proposal.changes).length
  )
    return commit();
  const consequences = proposal.events
    .filter((id) => id !== key && !defs[id].presentation?.hidden)
    .map((id) => `<p>${esc(defs[id].name)}</p>`);
  if (link)
    consequences.push(
      "<p>" +
        esc(defs[link.relationshipRef].name) +
        " · " +
        esc(link.operation === "link" ? doc.character.identity.displayName : "Remove link") +
        "</p>",
    );
  for (const [id, value] of Object.entries(proposal.ownerProposal?.changes ?? {})) {
    const pool = actorFor().resources[id];
    if (pool?.items) {
      if (sameList(pool.items, value)) continue;
      consequences.push(
        `<p>${esc(defs[pool.ref].name + " · " + showItems(pool.items) + " → " + showItems(value))}</p>`,
      );
      continue;
    }
    consequences.push(
      "<p>" +
        esc(
          defs[id].name +
            " · " +
            (pool?.current ?? "—") +
            " → " +
            (Array.isArray(value) ? value.length : value),
        ) +
        "</p>",
    );
  }
  for (const entry of [...proposal.log, ...(proposal.ownerProposal?.log ?? [])]) {
    if (entry.effectRef)
      consequences.push(
        `<p>${esc(defs[entry.effectRef].name)} · ${entry.remaining === undefined ? "Ends" : entry.remaining || "Active"}</p>`,
      );
  }
  for (const [id, value] of Object.entries(proposal.changes)) {
    if (result.resources[id]?.items) {
      const pool = result.resources[id];
      if (sameList(pool.items, value)) continue;
      consequences.push(
        `<p>${esc(defs[pool.ref].name + " · " + showItems(pool.items) + " → " + showItems(value))}</p>`,
      );
      continue;
    }
    if (result.resources[id]?.dice) {
      const pool = result.resources[id];
      consequences.push(`<p>${esc(defs[pool.ref].name)} · ${pool.current} → ${value.length}</p>`);
      continue;
    }
    if (result.values[id] === value) continue;
    const owners = [
      ...new Set(
        proposal.log
          .filter((r) => defs[r.resourceRef]?.resource.currentValueRef === id && r.owner !== r.resourceRef)
          .map((r) => defs[r.owner].name),
      ),
    ];
    consequences.push(
      `<p>${esc([defs[id].name, ...owners].join(" · "))} · ${esc(result.values[id] ?? "—")} → ${esc(value)}</p>`,
    );
  }
  const d = model.defs[key];
  const sources = event ? [] : (result.grantedBy[key] ?? []).map((id) => model.defs[id]);
  const grantingProtocols = sources.filter((d) => d.kind === "protocol");
  const providers = grantingProtocols.flatMap((p) =>
    Object.entries(result.conformances).flatMap(([target, table]) =>
      (table[p.id] ?? []).map((owner) => defs[target].name + " · " + p.name + " from " + defs[owner].name),
    ),
  );
  const description = event
    ? ""
    : [d, ...sources]
        .map((item) =>
          [
            item === d ? "" : "<p>Granted by " + esc(item.name) + "</p>",
            markdown(item.rulesText ?? item.presentation?.summary ?? ""),
            ...(item === d && sources.length ? [] : automationNotes(item)).map(
              (note) => "<p>" + esc(note) + "</p>",
            ),
          ].join(""),
        )
        .join("");
  const published = Object.values(result.capabilities[key]?.properties ?? {});
  const optionSources = new Set(published.map((p) => defs[p.ref].selectFromRef).filter(Boolean));
  const names = diceNames(defs, actorFor(), result);
  const inputs = isRoll ? rollInputs(result, rollRef) : new Set();
  const properties = published
    .filter(
      (p) => !optionSources.has(p.ref) && (!inputs.has(p.ref) || p.options?.length > 1 || rollable(p.value)),
    )
    .map(({ ref, value, options, inputRef }) => {
      const name = defs[ref].name;
      if (options?.length > 1)
        return select(
          inputRef,
          name,
          options.map((v) => [v, v]),
          value,
          "data-action-input",
        );
      const effective =
        ref === rollRef
          ? formatValue(preview.value, names) +
            (preview.bonus ? (preview.bonus > 0 ? " + " : " − ") + Math.abs(preview.bonus) : "")
          : formatValue(value, names);
      if ((stage?.choices.length || preview?.adjustmentInput) && ref === adjRef) return "";
      const control =
        ref !== rollRef && rollable(value)
          ? picker(preferred(), "Rolling method for " + esc(name), true, "standaloneMethod") +
            button("roll", esc("Roll " + name), "pill", ref) +
            '<p role="status"></p>'
          : "";
      const breakdown =
        ref === rollRef ? calculation(doc, model, result, ref, "roll", actorFor(), preview.entries).html : "";
      return `<section data-subject="${esc(result.subject)}"><details data-value="${esc(ref)}" ${breakdown ? "data-roll-breakdown" : ""}><summary>${esc(name)}<span> · <b>${esc(effective)}</b></span></summary>${breakdown}</details>${control}</section>`;
    })
    .join("");
  modal(
    d.name,
    (stage
      ? optionsHtml(stage, selected, preview) +
        adjustmentHtml(preview, adjRef, result.subject, defs)
      : html) +
      properties +
      (d.capability?.trigger ? "<p>" + esc(d.capability.trigger) + "</p>" : "") +
      description +
      [...new Set(providers)].map((text) => "<p>" + esc(text) + "</p>").join("") +
      protocolDetails(defs, result.conformances, [key]) +
      consequences.join("") +
      (event && !consequences.length ? "<p>No changes to apply.</p>" : ""),
    consequences.length || isRoll ? commit : null,
    preview?.firstGroup
      ? `Roll ${preview.firstGroup.size}d${preview.firstGroup.faces}`
      : isRoll
        ? esc(spec?.label ?? d.name)
        : "Apply",
    true,
    stage ? method : null,
  );
  dialogActor = result;
  for (const button of dialog.querySelectorAll("[data-adjust]")) {
    button.onclick = () => {
      const step = Number(button.dataset.adjust);
      const next = step ? situational + step : 0;
      try {
        action(key, event, manual, result, selected, method, undefined, next);
        dialog.querySelector('[data-adjust="' + (step || 1) + '"]').focus({ preventScroll: true });
      } catch (error) {
        dialog.querySelector("[role=alert]").textContent = error.message;
      }
    };
  }
  if (preview?.required) dialog.querySelector(".primary").disabled = true;
  dialog.onchange = ({ target }) => {
    if (target.name === "rollMethod") {
      method = target.value;
      return;
    }
    if (target.matches("[data-option]"))
      return changeOption(stage, selected, target, (next) =>
        action(key, event, manual, result, next, method, undefined, situational),
      );
    if (!target.matches("[data-action-input]")) return;
    try {
      const context = { ...result.context, [target.name]: target.value };
      const actor = resolve(doc, { subject: result.subject, context });
      const cap = actor.capabilities[key];
      if (!cap?.available) throw new Error(cap?.reasons.join(" · ") || "Action unavailable");
      action(key, false, undefined, actor, selected, method, undefined, situational);
      dialog.querySelector("form").elements.namedItem(target.name)?.focus();
    } catch (error) {
      target.value = published.find((p) => p.inputRef === target.name).value;
      dialog.querySelector("[role=alert]").textContent = error.message;
    }
  };
}
// Expand dependencies only as requested, so shared subexpressions stay cheap.
dialog.addEventListener(
  "toggle",
  ({ target }) => {
    if (target.open && target.matches("details[data-value]") && target.childElementCount === 1)
      target.insertAdjacentHTML(
        "beforeend",
        calculation(
          doc,
          model,
          actorFor(target.closest("[data-subject]")?.dataset.subject),
          target.dataset.value,
          "value",
          actorFor(),
        ).html,
      );
  },
  true,
);
async function click(b) {
  const { do: a, key, field, kind } = b.dataset;
  const actor = actorFor(b.closest("[data-subject]")?.dataset.subject);
  const { defs } = model ?? {};
  const { build, baseValues } = doc?.character ?? {};
  const plan = build?.advancement;
  switch (a) {
    case "settings":
      return settings(modal);
    case "explain": {
      const { title, html } = calculation(doc, model, actor, key, kind, actorFor());
      const context =
        preview !== undefined && preview !== current() ? `<p>Preview · Level ${preview}</p>` : "";
      return modal(title, context + `<div data-subject="${esc(actor.subject)}">${html}</div>`, null);
    }
    case "close":
      return dialog.close();
    case "library": {
      const list = Object.values(library());
      return modal(
        "My characters",
        list
          .map((file) => {
            const level = file.character.build.advancement?.attainedLevel;
            return button(
              "open",
              esc(file.character.identity.displayName) + (level ? " · Level " + level : ""),
              "pill",
              file.document.id,
            );
          })
          .join("") || "<p>No characters saved in this browser yet.</p>",
      );
    }
    case "open":
      openCharacter(library()[key], false);
      return dialog.close();
    case "new":
      return system ? fresh(system) : systems();
    case "systems":
      return systems();
    case "resume":
      return render(true);
    case "start":
      return fresh(available[key].source);
    case "install-catalog": {
      const entry = catalog[Number(key)];
      if (!entry) return;
      report(`Installing ${entry.name}…`);
      b.disabled = true;
      try {
        const res = await installCatalogEntry(entry);
        report();
        return handleRemoteResult(res);
      } catch (err) {
        return showDiagnostic(`Could not install ${entry.name}.`, err);
      } finally {
        if (b.isConnected) b.disabled = false;
      }
    }
    case "forget": {
      const source = available[key].source;
      return modal(
        "Remove system?",
        "<p>Remove " +
          esc(describe(source).system.name) +
          " from this browser? Saved characters keep their own rules.</p>",
        async () => {
          await forget(source);
          if (system === source) system = undefined;
          systems();
        },
        "Remove system",
      );
    }
    case "rules-yaml":
      return download(available[key].source, "yaml");
    case "rules":
      return download(available[key].source);
    case "json":
      return inspect();
    case "import":
      dialog.close();
      return $("#import").click();
    case "export-yaml":
      return download(doc, "yaml");
    case "export":
      return download(doc);
    case "edit":
      original = doc;
      doc = structuredClone(doc);
      delete doc.resolved;
      page = 0;
      preview = undefined;
      return render(true);
    case "cancel":
      return show(original, undefined, false);
    case "step":
      page = Number(key);
      return render(true);
    case "next":
      return next();
    case "back":
      page--;
      return render(true);
    case "track":
      if (key !== primary(doc)) chooseTrack(doc, model, key);
      break;
    case "array": {
      const f = model.steps[page].fields[Number(field)];
      assignArray(doc, f, f.arrays[key], defs[primary(doc)]?.track?.preferred ?? []);
      break;
    }
    case "plus":
    case "minus":
      baseValues[key] = (baseValues[key] ?? 0) + (a === "plus" ? 1 : -1);
      break;
    case "remove":
      if (Object.values(build.instances).some((x) => Object.values(x.links ?? {}).includes(key)))
        throw new Error("This item has attachments.");
      delete build.instances[key];
      break;
    case "progression":
      return progression(doc, model, modal);
    case "preview":
      preview = Number(key);
      break;
    case "return":
      preview = current();
      break;
    case "advance":
      return levelForm(doc, model, modal, save, current() + 1, true);
    case "slot":
    case "plan":
      return levelForm(doc, model, modal, save, key ? Number(key) : undefined, false);
    case "clear":
      return modal(
        "Clear this plan?",
        "<p>Later plans will keep their pinned ranks.</p>",
        () => {
          const copy = structuredClone(doc);
          copy.character.build.advancement.steps = plan.steps.filter((s) => s.level !== Number(key));
          save(copy);
        },
        "Clear plan",
      );
    case "override":
      b.closest("details").open = false;
      return overrideDialog({ doc, actor, defs, modal, show, dialog }, key);
    case "resource-use":
      return resourceDialog({ doc, actor, defs, modal, show, dialog }, key);
    case "roll":
      withDice(
        modal,
        b.previousElementSibling.value,
        (provider) => rollMessage(actor.values[key], 0, actor, provider),
        (message) => {
          if (b.isConnected) b.nextElementSibling.textContent = message;
          else modal("Roll result", "<p>" + esc(message) + "</p>", null);
        },
        true,
      );
      return;
    case "use":
    case "event":
      return action(key, a === "event", undefined, actor);
    default:
      return;
  }
  render();
}
document.addEventListener("click", async (event) => {
  const b = event.target.closest("button[data-do]");
  if (!b) return;
  report();
  try {
    await click(b);
  } catch (e) {
    report(e.message);
  }
});
function bind(t) {
  const {
    value,
    name: k,
    checked,
    dataset: { bind, field },
  } = t;
  const { build, baseValues: base, identity } = doc.character;
  switch (bind) {
    case "identity":
      identity[k === "name" ? "displayName" : k] = value;
      return;
    case "value": {
      const d = model.defs[k];
      if (value === "" && !["string", "boolean"].includes(d.valueType)) delete base[k];
      else {
        const v =
          t.tagName === "TEXTAREA"
            ? JSON.parse(value)
            : t.type === "checkbox"
              ? checked
              : t.type === "number"
                ? Number(value)
                : value;
        base[k] = typed(d.valueType, v);
      }
      // Preserve the next click when a text field blurs. Replace controls only
      // when editing the value changes which decisions are available.
      if (t.type !== "checkbox" && t.tagName !== "SELECT") {
        const before = result.decisions;
        result = resolve(doc);
        if (JSON.stringify(before) !== JSON.stringify(result.decisions)) break;
        const side = main.querySelector("aside .scores");
        if (side) side.outerHTML = scores(model, result.values);
        return;
      }
      break;
    }
    case "swap": {
      const other = model.steps[page].fields[field].refs.find((id) => base[id] === Number(value));
      base[other] = base[k];
      base[k] = Number(value);
      break;
    }
    case "choice": {
      const refs =
        t.type === "checkbox"
          ? Array.from(main.querySelectorAll('[data-bind="choice"]:checked'))
              .filter((el) => el.name === k)
              .map((el) => el.value)
          : value
            ? [value]
            : [];
      const plan = (build.advancement ??= { attainedLevel: 0, steps: [], selections: [] });
      const owner = plan.steps.find((s) => s.selections?.some((x) => x.choiceRef === k)) ?? plan;
      selectOptions(owner.selections, k, refs);
      break;
    }
    case "origin": {
      const old = build.origins.find((o) => o.slot === k);
      if (old) old.definitionRef = value;
      else build.origins.push({ slot: k, definitionRef: value });
      break;
    }
    case "type":
      build.typeRefs = [...(build.typeRefs ?? []).filter((id) => id !== k), ...(checked ? [k] : [])];
      break;
    case "instance":
      if (value) addInstance(doc, value);
      break;
    default:
      return;
  }
  render();
}
main.oninput = ({ target: t }) => {
  if (t.dataset.bind === "identity") bind(t);
};
main.onchange = ({ target: t }) => {
  if (!t.dataset.bind || !doc) return;
  report();
  t.setCustomValidity("");
  try {
    bind(t);
  } catch (e) {
    t.setCustomValidity(e.message);
    report(e.message);
  }
};
main.onsubmit = async (event) => {
  const form = event.target.closest('form[data-form="remote"]');
  if (!form) return;
  event.preventDefault();
  const input = String(new FormData(form).get("source") ?? "").trim();
  const submitBtn = form.querySelector('button[type="submit"]');
  if (!input) return report("Enter a system URL, GitHub package, or local path.");
  report(`Loading ${input}…`);
  if (submitBtn) submitBtn.disabled = true;
  try {
    const res = await resolveRemoteSource(input);
    report();
    await handleRemoteResult(res);
  } catch (err) {
    showDiagnostic("Could not load this system.", err);
  } finally {
    if (submitBtn?.isConnected) submitBtn.disabled = false;
  }
};
$("#import").onchange = async (event) => {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  try {
    report();
    let next = parseRolemodel(await file.text(), fileFormat(file.name),file.name);
    if (next.document.kind === "ruleset") return await loadSystem(next);
    if (next.document.kind === "template") next = instantiate(next, newId());
    const old = library()[next.document.id];
    if (old && !equal(old, next))
      return modal(
        "Open a different revision?",
        "<p>This will replace the local copy of this character.</p>",
        () => openCharacter(next),
        "Replace local copy",
      );
    openCharacter(next);
  } catch (err) {
    showDiagnostic("Could not open this file.", err);
  }
};
async function boot() {
  const storageNotice = await restoreSystems();
  const preloadUrl = document.querySelector('meta[name="rolemodel-preload"]')?.content;
  if (preloadUrl) {
    const response = await fetch(preloadUrl);
    if (!response.ok) throw new Error(`Could not load preloaded system (HTTP ${response.status}).`);
    bundled = parseRolemodel(await response.text(), "json", preloadUrl);
  }
  report(storageNotice);
  systems();
  const linked = new URLSearchParams(location.search).get("system");
  if (linked) {
    history.replaceState(null, "", location.pathname + location.hash);
    modal(
      "Install linked system?",
      `<p>Install rules from:</p><p><code>${esc(linked)}</code></p><p>Existing characters keep their embedded rules.</p>`,
      async () => {
        const res = await resolveRemoteSource(linked);
        if (res.kind === "site") {
          const installed = await installSiteVersion(res.siteUrl, res.index);
          await loadSystem(installed.doc, installed.meta);
        } else {
          await loadSystem(res.doc, res.meta);
        }
      },
      "Install system",
      true,
    );
  }
}
await boot();
