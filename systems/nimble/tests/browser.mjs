import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { rolemodel, ruleset, sample as samplePath } from "../rolemodel.mjs";
const { withPreview } = await rolemodel("tests/browser-helpers.mjs");
await withPreview(ruleset, async ({ page, url, click, field, screen, attribution, json, serve }) => {
  assert.match(await attribution(), /Nimble rules pack is an independent product/);
  assert.doesNotMatch(await attribution(), /Rolemodel is an independent product/);
  await screen("selector");
  await click("New character");
  const sample = (await page.locator(".tile").count()) === 1;
  await screen("classes");
  assert(!(await page.locator("#import").isVisible()));
  await page.setViewportSize({ width: 390, height: 844 });
  await screen("mobile");
  await page.setViewportSize({ width: 1280, height: 860 });
  if (!sample) {
    await page.locator(".tile").filter({ hasText: "Hunter" }).click();
    await page.getByText("Mark your quarry", { exact: false }).waitFor();
    await page.locator(".tile").filter({ hasText: "Berserker" }).click();
  }
  await click("Continue");
  await field("nimble.ancestry").selectOption("nimble.ancestry.dwarf");
  await click("Continue");
  await screen("stats");
  await click("Continue");
  assert.match(await page.locator("#message").innerText(), /4 points/);
  for (const s of ["Might", "Lore", "Might", "Insight"]) await click("Add " + s);
  await click("Continue");
  await field("name").fill("River Storm");
  await click("View JSON");
  assert.equal((await json()).character.identity.displayName, "River Storm");
  await click("Inputs");
  assert.equal((await json()).identity.displayName, "River Storm");
  await click("Rules");
  assert((await json()).definitions["nimble.class.berserker"].track);
  await click("Projection");
  assert.equal((await json()).level, 1);
  await click("Close");
  await click("Create character");
  await page.getByRole("heading", { name: "Languages", exact: true }).waitFor();
  await page.locator("summary").getByText("Dwarvish", { exact: true }).waitFor();
  await page.getByText("Hit Dice · 3 / 3", { exact: true }).waitFor();
  await page.getByText(sample ? "Wounds · 0 / 7" : "Wounds · 0 / 6", { exact: true }).waitFor();
  await page
    .locator(".skill")
    .filter({ hasText: /^Speed5$/ })
    .waitFor();
  const math = page.locator("dialog .calculation").first();
  await click("Explain Speed");
  assert.match(await math.innerText(), /Stout/);
  assert.match(await math.innerText(), /6 − 1 → 5/);
  await click("Close");
  await click("Explain Wounds");
  assert.match(await math.innerText(), /Stout/);
  if (!sample) assert.match(await math.innerText(), /Back Out of Retirement/);
  await screen("wounds-calculation");
  await click("Close");
  await click("Explain Might");
  assert.match(await math.innerText(), /Strength \+ Might/);
  await math.locator("summary").filter({ hasText: "Strength" }).click();
  await math.locator("details .calculation li").waitFor();
  await screen("skill-calculation");
  await click("Close");
  await click("+1 Wounds");
  await click("+1 Wounds");
  await click("−1 Hit Dice");
  await click("Safe rest");
  await click("Apply");
  await page.getByText(sample ? "Wounds · 1 / 7" : "Wounds · 1 / 6", { exact: true }).waitFor();
  await page.getByText("Hit Dice · 3 / 3", { exact: true }).waitFor();
  await click("Start encounter");
  await page.locator("dialog").getByText("In combat · Active").waitFor();
  await click("Close");
  assert.equal(await page.locator(".sheet").getByText("In combat", { exact: true }).count(), 0);
  await click("Start encounter");
  await click("Apply");
  await page.locator(".sheet").getByText("In combat", { exact: true }).waitFor();
  await click("End encounter");
  await click("Apply");
  assert.equal(await page.locator(".sheet").getByText("In combat", { exact: true }).count(), 0);
  await screen("sheet");
  await click("Equip Battleaxe");
  await click("View JSON");
  const equipped = await json();
  const weapon = Object.values(equipped.character.build.instances).find(
    (item) => item.definitionRef === "nimble.weapon.battleaxe",
  );
  assert.equal(weapon.links["nimble.equippedBy"], equipped.document.id);
  await click("Close");
  await click("Attack · Battleaxe");
  const damage = page.locator("dialog summary").filter({ hasText: "Damage ·" });
  assert.match(await damage.innerText(), /1d10 \+ 2 Slashing/);
  await damage.click();
  await math.locator("summary").filter({ hasText: "Damage bonus" }).click();
  await math.getByText("Owner · Strength", { exact: false }).first().waitFor();
  const preview = page.getByRole("button", { name: "Roll Damage", exact: true });
  assert.equal(await preview.count(), 0);
  assert.equal(await page.getByRole("button", { name: "Attack & Roll", exact: true }).count(), 1);
  await click("Close");
  await click("Unequip Battleaxe");
  assert.equal(await page.getByRole("button", { name: "Attack · Battleaxe" }).count(), 0);
  await page.getByRole("heading", { name: "Triggered effects", exact: true }).waitFor();
  await page.locator(".mechanic").getByText("When you are attacked · Insufficient Fury Dice").waitFor();
  await page.getByText("1 / 1 remaining · Turn", { exact: true }).waitFor();
  await click("Rage");
  await page.locator("dialog").getByText("Granted by Rage", { exact: true }).waitFor();
  const held = Number(await page.locator("dialog .die-face b").innerText());
  assert(held >= 1 && held <= 4);
  await click("Apply");
  const die = page.locator("main .held-dice .die-face b");
  assert.equal(await die.innerText(), String(held));
  await click("Equip Battleaxe");
  await click("Attack · Battleaxe");
  assert((await damage.innerText()).includes("+ " + held + " (d4) Fury Dice"));
  await damage.click();
  await math.locator(".calculation-total").filter({ hasText: "Fury Dice" }).first().waitFor();
  assert.equal(((await page.locator("dialog").innerText()).match(/Damage bonus/g) ?? []).length, 1);
  assert.equal(await math.locator("summary").filter({ hasText: "Damage bonus" }).count(), 1);
  assert.equal(await preview.count(), 0);
  await click("Close");
  await page.getByText("Actions · 2 / 3", { exact: true }).waitFor();
  await click("Attack · Battleaxe");
  await click("Attack & Roll");
  const breakdown = await page.locator("dialog p").first().innerText();
  assert(breakdown.includes("Fury Dice d4 · " + held));
  assert(breakdown.endsWith("Total " + (Number(breakdown.match(/\[(\d+)\]/)[1]) + 2 + held)));
  await click("Close");
  await click("Attack · Battleaxe");
  await page.locator("dialog").getByText("Disadvantage · 1", { exact: true }).waitFor();
  await click("Attack & Roll");
  assert.match(await page.locator("dialog").innerText(), /Discarded \[\d+\]/);
  await click("Close");
  await page.getByText("Actions · 0 / 3", { exact: true }).waitFor();
  assert(await page.getByRole("button", { name: "Attack · Battleaxe", exact: true }).isDisabled());
  await click("Unequip Battleaxe");
  await screen("fury");
  assert(await page.getByRole("button", { name: "Rage", exact: true }).isDisabled());
  await page.getByText("0 / 1 remaining", { exact: false }).waitFor();
  await click("Explain Rage uses");
  assert.match(await math.innerText(), /1 − 1 → 0/);
  await click("Close");
  await click("End turn");
  await click("Apply");
  await click("Defend");
  await click("Apply");
  assert(await page.getByRole("button", { name: "Defend", exact: true }).isDisabled());
  await click("Start turn");
  await click("Apply");
  await page.getByText("1 / 1 remaining · Turn", { exact: true }).waitFor();
  await page.getByText("Actions · 2 / 3", { exact: true }).waitFor();
  await click("−1 HP");
  await click("Plan a level");
  await field("nimble.hp").fill("7");
  await click("Save plan");
  await page.getByText("Previewing level 2.", { exact: false }).waitFor();
  await click("Explain Hit points");
  assert.match(await math.innerText(), /Level 2/);
  assert.match(await math.innerText(), /20 \+ 7 → 27/);
  await click("Close");
  await click("Level up");
  await click("Confirm level up");
  await click("Level up");
  await field("nimble.hp").fill("8");
  await click("Confirm level up");
  await click("View class progression");
  assert.equal(await page.locator("#milestones details").count(), 20);
  if (!sample) {
    await field("track").selectOption({ label: "Mage" });
    await field("nimble.class.mage.level3.path.choose").selectOption({ label: "Chaos" });
    await page.locator("#milestones summary").nth(2).click();
    await page.locator("#milestones details[open]").getByText("Chaos", { exact: true }).waitFor();
  }
  await click("Close");
  if (!sample) {
    await click("Plan a level");
    await field("target").selectOption({ label: "5" });
    await field("hero").selectOption({ label: "Commander" });
    await page.getByRole("heading", { name: "Commander 1", exact: true }).waitFor();
    await click("Save plan");
    await page.getByText("Level 4 · Undecided").waitFor();
    await page.getByText("Level 5 · Commander 1").waitFor();
    await screen("sparse");
    await click("Plan a level");
    await field("hero").selectOption({ label: "Commander" });
    await click("Save plan");
    await page.getByText("Level 5 is pinned", { exact: false }).waitFor();
    await screen("warning");
    const download = page.waitForEvent("download");
    await click("Export JSON");
    const buffer = await readFile(await (await download).path());
    const steps = JSON.parse(buffer).character.build.advancement.steps;
    assert.deepEqual(
      steps.slice(-2).map((s) => [s.level, s.progressionLevel]),
      [
        [4, 1],
        [5, 1],
      ],
    );
    await click("New character");
    await page
      .locator("#import")
      .setInputFiles({ name: "conflict.json", mimeType: "application/json", buffer });
    await page.getByText("Level 5 is pinned", { exact: false }).waitFor();
    const fourth = page.locator(".plan-row").filter({ hasText: "Level 4" });
    await fourth.getByRole("button", { name: "Clear" }).click();
    await click("Clear plan");
    await page.getByText("Level 4 · Undecided").waitFor();
    assert.equal(await page.getByText("Level 5 is pinned", { exact: false }).count(), 0);
  }
  await click("Edit character");
  await click("Continue");
  await click("Continue");
  await click("Continue");
  await page.locator("main textarea[name=notes]").fill("Common");
  await click("Save changes");
  const pending = page.waitForEvent("download");
  await click("Export JSON");
  const path = await (await pending).path();
  const file = JSON.parse(await readFile(path));
  await click("View JSON");
  assert.deepEqual(await json(), file);
  assert.equal(file.extensions, undefined);
  await click("Close");
  assert.equal(file.character.build.advancement.attainedLevel, 3);
  assert.equal(file.character.identity.notes, "Common");
  assert.equal(file.character.state.values["nimble.hp.current"], 19);
  assert.equal(file.character.state.values["nimble.fury.current"].length, 1);
  assert.equal(file.character.state.values["nimble.fury.current"][0].result, held);
  await page.reload();
  await click("My characters");
  await click("River Storm · Level 3");
  assert.equal(await die.innerText(), String(held));
  await click("End turn");
  await click("Apply");
  await click("Start turn");
  await click("Apply");
  assert.equal(await die.count(), 2);
  await click("Rage");
  const choices = page.locator("dialog .dice-picker input");
  assert.equal(await choices.count(), 3);
  const newest = await page.locator("dialog .dice-picker .die-face b").last().innerText();
  await choices.nth(0).check();
  await choices.nth(1).uncheck();
  await choices.nth(2).check();
  await click("Apply");
  assert.deepEqual(await die.allInnerTexts(), [String(held), newest]);
  await click("Spend die");
  await choices.nth(0).check();
  await click("Apply");
  assert.equal(await die.innerText(), newest);
  await click("End Rage");
  await click("Apply");
  assert.equal(await die.count(), 0);
  await click("New character");
  await page
    .locator("#import")
    .setInputFiles({ name: "hero.json", mimeType: "application/json", buffer: await readFile(path) });
  await click("Replace local copy");
  await page.getByRole("heading", { name: "River Storm" }).waitFor();
  assert.equal(await die.innerText(), String(held));
  if (!sample) {
    await page.getByText("Level 5 · Commander 1").waitFor();
    await click("Preview level 5");
    await page.getByText("Previewing level 5.", { exact: false }).waitFor();
    await click("Return to current level");
  }
  await page.setViewportSize({ width: 375, height: 800 });
  await screen("sheet-mobile");
  await click("Explain Hit points");
  assert.match(await math.innerText(), /Level 3/);
  assert(await page.locator("dialog").evaluate((el) => el.scrollWidth <= el.clientWidth));
  await screen("math-mobile");
  await page.keyboard.press("Escape");
  await page.locator("#import").setInputFiles("examples/valid/nimble-berserker.rolemodel.json");
  await page.getByRole("heading", { name: "Brakka Stonefury" }).waitFor();
  if (!sample) {
    await click("New character");
    await page.locator(".tile").filter({ hasText: "Mage" }).click();
    await click("Continue");
    await field("nimble.ancestry").selectOption({ label: "Elf" });
    await click("Continue");
    await click("Balanced");
    for (const s of ["Might", "Finesse", "Arcana", "Insight"]) await click("Add " + s);
    await click("Continue");
    const firstLanguage = field("nimble.language.elective.1");
    assert.equal(await firstLanguage.locator('option[value="nimble.language.elvish.learn"]').count(), 0);
    await firstLanguage.selectOption({ label: "Draconic" });
    await field("name").fill("Nara Vale");
    await click("Create character");
    await page.locator("summary").getByText("Draconic", { exact: true }).waitFor();
    await page.locator("summary").getByText("Elvish", { exact: true }).waitFor();
    await click("Level up");
    await field("nimble.hp").fill("6");
    await click("Confirm level up");
    await page.getByText("Mana · 8 / 8").waitFor();
    await click("Spend 1 mana");
    await click("Apply");
    await page.getByText("Mana · 7 / 8").waitFor();
    await click("Safe rest");
    await click("Apply");
    await page.getByText("Mana · 8 / 8").waitFor();
    await screen("mage");

    // Use a fresh origin and a bundle that has no Mage definitions.
    const pendingMage = page.waitForEvent("download");
    await click("Export JSON");
    const mage = await readFile(await (await pendingMage).path());
    const sampleServer = await serve(0, samplePath);
    try {
      await page.goto("http://127.0.0.1:" + sampleServer.address().port);
      await click("New character");
      assert.equal(await page.locator(".tile").count(), 1);
      await page
        .locator("#import")
        .setInputFiles({ name: "mage.json", mimeType: "application/json", buffer: mage });
      await page.getByText("Mana · 8 / 8").waitFor();
      await click("Edit character");
      assert.match(await page.locator(".tile[aria-pressed=true]").innerText(), /Mage/);
      await click("Continue");
      assert.equal(await field("nimble.ancestry").locator("option:checked").innerText(), "Elf");
      await click("Continue");
      await click("Continue");
      await field("name").fill("Nara abroad");
      await click("Save changes");
      await click("Level up");
      await field("nimble.class.mage.level3.path.choose").selectOption({ label: "Chaos" });
      await field("nimble.hp").fill("4");
      await click("Confirm level up");
      await page.getByText("Mage 3 · Chaos", { exact: false }).waitFor();
      await click("View JSON");
      assert.deepEqual((await json()).rules, JSON.parse(mage).rules);
      await click("Close");
    } finally {
      sampleServer.close();
    }
    await page.goto(url);
  }
  await page.setViewportSize({ width: 1140, height: 820 });
  if (sample) await click("Systems");
  const exporting = page.waitForEvent("download");
  await click("Export ruleset");
  const bundled = JSON.parse(await readFile(await (await exporting).path()));
  assert.equal(bundled.document.kind, "ruleset");
  assert.equal(bundled.character, undefined);
  for (const source of Object.values(bundled.rules.sources)) {
    assert.equal(source.license.id, "Nimble-3rd-Party-Creator-License-2.0");
    assert.match(source.license.attribution, /Nimble rules pack is an independent product/);
  }
  await click("New character");
  await page.getByRole("heading", { name: "Choose your class" }).waitFor();

  // Import a separate homebrew character with a choice of two unequal scores.
  equipped.document.id = "hero.flexible";
  equipped.character.identity.displayName = "Flexible";
  weapon.links["nimble.equippedBy"] = equipped.document.id;
  equipped.character.baseValues["nimble.stat.DEX"] = -1;
  equipped.rules.definitions["nimble.type.hero"].mechanics = [
    {
      kind: "modify",
      attached: true,
      definitionRef: "nimble.weapon.battleaxe.attack",
      property: "allowedAttackStats",
      phase: "collection",
      operation: "append",
      priority: 1,
      value: { kind: "literal", value: "DEX" },
    },
  ];
  await page.locator("#import").setInputFiles({
    name: "flex.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(equipped)),
  });
  await click("Attack · Battleaxe");
  assert.equal(await page.locator("dialog select").count(), 1, await page.locator("dialog").innerText());
  const stat = page.getByRole("combobox", { name: "Attack stat", exact: true });
  assert.equal(await stat.inputValue(), "STR");
  await stat.selectOption("DEX");
  assert.match(await damage.innerText(), /1d10 − 1 Slashing/);
  await damage.click();
  await math.locator("summary").filter({ hasText: "Damage bonus" }).click();
  await math.getByText("Owner · Dexterity", { exact: false }).first().waitFor();
  assert.equal(await preview.count(), 0);
  await click("Attack & Roll");
  assert.match(await page.locator("dialog").innerText(), /Slashing \[\d+\] − 1 = \d+/);
  await click("Close");
  await click("Attack · Battleaxe");
  assert.equal(await stat.inputValue(), "STR");
  await click("Close");

  // An independently rollable property keeps its control.
  delete equipped.rules.definitions["nimble.weapon.battleaxe.attack"].capability.roll;
  equipped.document.id = "hero.standalone";
  weapon.links["nimble.equippedBy"] = equipped.document.id;
  await page.locator("#import").setInputFiles({
    name: "standalone.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(equipped)),
  });
  await click("Attack · Battleaxe");
  await click("Roll Damage");
  assert.match(await page.locator("dialog [role=status]").innerText(), /Slashing \[\d+\] \+ 2 = \d+/);
});
console.log("Nimble browser checks passed.");
