import { rankOf, rankSources } from "../src/progressions.mjs";
import { matches, resolve } from "../src/resolver.mjs";
import { primary, nextRank, setStep } from "./model.mjs";
import { area, field, choice, select, options, features, esc, progressionLabel } from "./views.mjs";

const $ = (s) => document.querySelector("dialog " + s);
export function progression(doc, model, modal) {
  const { tracks, defs } = model;
  const title = progressionLabel(model);
  modal(
    title + " progression",
    select("track", title, options(tracks, defs), primary(doc)) +
      '<div id="paths"></div><div id="milestones"></div>',
  );
  const result = resolve(doc);
  const attained = result.progressionLevels;
  function configure() {
    const ref = $('[name="track"]').value;
    const rows = defs[ref].milestones ?? [];
    const paths = rows
      .flatMap((r) => r.choiceRefs ?? [])
      .map((id) => ({
        id,
        refs: model.ordered
          .filter(
            (o) =>
              (o.progressionRef === ref || (o.kind === "progression" && rankSources(o, defs).length)) &&
              matches(o, defs[id].choice.optionFilter, defs),
          )
          .map((o) => o.id),
      }))
      .filter((p) => p.refs.length);
    const plan = doc.character.build.advancement;
    const picks = [...plan.selections, ...plan.steps.flatMap((s) => s.selections ?? [])];
    $("#paths").innerHTML = paths
      .map(({ id, refs }) =>
        select(
          id,
          defs[id].name,
          [["", title + " only"], ...options(refs, defs)],
          picks.find((p) => p.choiceRef === id)?.optionRefs[0],
        ),
      )
      .join("");
    function show() {
      const selected = [...$("#paths").querySelectorAll("select")]
        .filter((el) => el.value)
        .map((el) => ({
          definition: defs[el.value],
          start: rows.find((row) => row.choiceRefs?.includes(el.name)).level,
        }));
      const previous = new Map();
      const warnings = new Set();
      $("#milestones").innerHTML = rows
        .map((r) => {
          const extra = selected
            .filter(({ start }) => r.level >= start)
            .map(({ definition: d }) => {
              const before = previous.get(d.id) ?? 0;
              try {
                const rank = rankOf(
                  d,
                  defs,
                  { ...attained, [ref]: r.level },
                  r.level,
                  (id) => result.values[id],
                );
                previous.set(d.id, rank);
                const refs = (d.milestones ?? [])
                  .filter((m) => m.level > before && m.level <= rank)
                  .flatMap((m) => [...(m.grantRefs ?? []), ...(m.choiceRefs ?? [])]);
                return { name: d.name, refs };
              } catch (error) {
                warnings.add(d.name + " · " + error.message);
                return { name: d.name, refs: [] };
              }
            })
            .filter((x) => x.refs.length);
          const ids = [...(r.grantRefs ?? []), ...(r.choiceRefs ?? []), ...extra.flatMap((x) => x.refs)];
          return `<details><summary><strong>${r.level}</strong> ${esc(ids.map((k) => defs[k].name).join(" · "))}${attained[ref] === r.level ? " (current)" : ""}</summary>
       ${features(r.grantRefs, defs)}${extra.map((x) => `<b>${esc(x.name)}</b>${features(x.refs, defs)}`).join("")}</details>`;
        })
        .join("");
      for (const warning of warnings)
        $("#milestones").insertAdjacentHTML("afterbegin", `<p class="notice">${esc(warning)}</p>`);
    }
    $("#paths").onchange = show;
    show();
  }
  $('[name="track"]').onchange = configure;
  configure();
}
export function levelForm(doc, model, modal, save, initial, advance) {
  const { defs, tracks, limit } = model;
  const plan = doc.character.build.advancement;
  const current = plan.attainedLevel;
  const earned = initial <= current;
  const required = advance || earned;
  const fixed = required || initial !== undefined;
  const last = plan.steps.at(-1).level;
  initial ??= plan.steps.findIndex((s, i) => s.level !== i + 1) + 1 || Math.min(last + 1, limit);
  let level, ref, rank, old, row;
  // Large tracks can use a numeric target without allocating every intervening level.
  const target = fixed
    ? ""
    : limit - current > 100
      ? field(
          "target",
          "Character level",
          initial,
          `type="number" min="${current + 1}" max="${limit}" required`,
        )
      : select(
          "target",
          "Character level",
          Array.from({ length: limit - current }, (_, i) => [current + i + 1, current + i + 1]),
          initial,
        );
  modal(
    advance ? "Advance to level " + initial : "Plan advancement",
    target + '<div id="track-picker"></div><div id="level-fields"></div>',
    (data) => {
      if (!row) throw new Error("Choose an available rank.");
      const next = structuredClone(doc);
      const step = { ...old, level, progressionRef: ref, progressionLevel: rank, inputs: {}, selections: [] };
      for (const input of defs[ref].track?.inputs ?? []) {
        const value = data.get(input.id);
        if (value) step.inputs[input.id] = input.targetRef ? Number(value) : value;
        else if (required) throw new Error("Enter " + input.label);
      }
      for (const id of row.choiceRefs ?? []) {
        const optionRefs = data.getAll(id).filter(Boolean);
        if (optionRefs.length) step.selections.push({ choiceRef: id, optionRefs });
      }
      const notes = { ...step.recordedValues };
      const noteKey = "rolemodel.notes.level" + level;
      if (data.get("notes")) notes[noteKey] = data.get("notes");
      else delete notes[noteKey];
      step.recordedValues = notes;
      setStep(next, step, advance);
      const result = resolve(next, { level });
      for (const id of row.choiceRefs ?? [])
        if (result.selectionStatuses[id] === "invalid")
          throw new Error("Choose valid, distinct options for " + defs[id].name);
      for (const [id, v] of Object.entries(result.values)) {
        const max = defs[id].constraints?.maximum;
        if (typeof max === "number" && v > max) throw new Error(defs[id].name + " limit is " + max);
      }
      save(next, level);
    },
    advance ? "Confirm level up" : "Save plan",
  );
  function configure() {
    level = Number($('[name="target"]')?.value ?? initial);
    const saved = plan.steps.find((s) => s.level === level);
    const chosen = saved?.progressionRef ?? plan.steps.filter((s) => s.level < level).at(-1)?.progressionRef;
    $("#track-picker").innerHTML =
      select("hero", progressionLabel(model), options(earned ? [chosen] : tracks, defs), chosen) +
      `<p>${esc(model.creation.progressionHelp)}</p>`;
    const picker = $('[name="hero"]');
    function update() {
      ref = picker.value;
      const d = defs[ref];
      rank = nextRank(plan, ref, level);
      old = saved?.progressionRef === ref ? saved : {};
      // A track may only list levels where something changes.
      row =
        rank <= (d.milestones?.at(-1)?.level ?? 0)
          ? (d.milestones.find((m) => m.level === rank) ?? { level: rank })
          : undefined;
      const heading = `<h3>${esc(d.name)} ${rank}</h3>`;
      if (!row) {
        $("#level-fields").innerHTML = heading + "<p>No milestone defined for this rank.</p>";
        return;
      }
      const draft = structuredClone(doc);
      setStep(draft, { level, progressionRef: ref, progressionLevel: rank });
      const result = resolve(draft, { level });
      const used = new Map();
      const fields = (row.choiceRefs ?? [])
        .map((id) => {
          const decision = result.decisions[id];
          if (!decision) return "";
          const existing = old.selections?.find((s) => s.choiceRef === id);
          const group = defs[id].choice.distinctGroup;
          const taken = used.get(group) ?? new Set();
          const selected =
            existing?.optionRefs ??
            decision.eligibleRefs.filter((k) => !taken.has(k)).slice(0, decision.minimum);
          if (group) used.set(group, new Set([...taken, ...selected]));
          return (
            choice(id, { ...decision, optionRefs: selected }, defs) +
            `<details><summary>Compare options</summary>${features(decision.eligibleRefs, defs)}</details>`
          );
        })
        .join("");
      const inputs = (d.track?.inputs ?? [])
        .map((f) => {
          const name = f.label + (required ? "" : " (optional)");
          const v = old.inputs?.[f.id];
          const req = required ? "required" : "";
          return (
            (f.targetRef
              ? field(f.id, name, v, `type="number" min="${f.minimum ?? ""}" max="${f.maximum ?? ""}" ${req}`)
              : select(
                  f.id,
                  name,
                  [...(required ? [] : [["", "Decide later"]]), ...options(f.targets, defs)],
                  v,
                  req,
                )) + (f.help ? `<p>${esc(f.help)}</p>` : "")
          );
        })
        .join("");
      $("#level-fields").innerHTML =
        heading +
        (old.progressionLevel && rank !== old.progressionLevel
          ? `<p class="notice">Saving changes the pinned rank from ${old.progressionLevel} to ${rank}.</p>`
          : "") +
        features(row.grantRefs, defs) +
        fields +
        inputs +
        area("notes", "Other choices or reminders", old.recordedValues?.["rolemodel.notes.level" + level]);
    }
    picker.onchange = update;
    update();
  }
  if (!fixed) $('[name="target"]').onchange = configure;
  configure();
}
