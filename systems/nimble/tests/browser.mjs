import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { rolemodel, ruleset, sample as samplePath } from "../rolemodel.mjs";
const { decodeDocument } = await rolemodel("src/documents.mjs");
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
  assert((await json()).definitions["nimble.hero"].definitions.Berserker.track);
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
  const resource = async (name) => {
    await page.locator("main").getByRole("button", { name, exact: true }).click();
  };
  const confirmResource = async (name) => page.locator("dialog .primary").click();
  await resource("Gain Wound");
  await confirmResource();
  await resource("Gain Wound");
  await confirmResource();
  await resource("Spend Hit Die");
  await click("Roll 1d12");
  await confirmResource();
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
  await click("Move");
  await page.getByRole("combobox", { name: "Terrain" }).selectOption("Difficult or climbing");
  assert.equal(await page.locator('dialog [data-value="nimble.move.distance"] summary b').innerText(), "2.5");
  await click("Cancel");
  await click("Assess");
  await page.getByRole("combobox", { name: "Purpose" }).selectOption("Create an Opening");
  await page.getByRole("combobox", { name: "Skill", exact: true }).selectOption("Lore");
  assert.match(await page.locator("dialog").innerText(), /next Primary Die/);
  await page.getByLabel("Rolling method", { exact: true }).selectOption("manual");
  await click("Roll 1d20");
  await field("face").fill("20");
  await click("Confirm results");
  assert.match(await page.locator("dialog").innerText(), /Success/);
  await click("Cancel");
  await click("Assess");
  assert.equal(
    await page.getByRole("combobox", { name: "Skill", exact: true }).locator('option[value="Lore"]').count(),
    1,
  );
  await click("Cancel");
  await page.getByText("Actions · 3 / 3", { exact: true }).waitFor();
  const handsUsed = page.getByRole("button", { name: "Explain Hands", exact: true });
  const slotsUsed = page.getByRole("button", { name: "Explain Inventory slots", exact: true });
  await click("Carry Battleaxe");
  assert.match(await slotsUsed.innerText(), /2 \/ 12/);
  assert.match(await handsUsed.innerText(), /0 \/ 2/);
  assert.equal(await page.getByRole("button", { name: "Attack · Battleaxe" }).count(), 0);
  await click("Equip Battleaxe");
  assert.match(await handsUsed.innerText(), /2 \/ 2/);
  assert.match(await slotsUsed.innerText(), /2 \/ 12/);
  await click("Stop carrying Battleaxe");
  assert.match(await slotsUsed.innerText(), /0 \/ 12/);
  assert.match(await handsUsed.innerText(), /2 \/ 2/);
  await click("View JSON");
  const portable = await json();
  assert.equal(portable.aliases.STR, "nimble.stat.STR");
  const equipped = decodeDocument(portable);
  const weapon = Object.values(equipped.character.build.instances).find(
    (item) => item.definitionRef === "nimble.weapon.battleaxe",
  );
  assert.equal(weapon.links["nimble.heldBy"], equipped.document.id);
  await click("Close");
  await click("Attack · Battleaxe");
  const damage = page.locator("dialog summary").filter({ hasText: "Damage ·" });
  assert.match(await damage.innerText(), /1d10 \+ 2 Slashing/);
  await damage.click();

  await math.getByText("Owner · Strength", { exact: false }).first().waitFor();
  const help = page.getByRole("checkbox", { name: "Help from an ally" });
  assert.equal(await help.isChecked(), false);
  await help.check();
  const balance = page.locator("dialog .roll-balance");
  const net = balance.locator("strong").first();
  assert.equal(await net.innerText(), "Advantage 1");
  assert.doesNotMatch(await page.locator("dialog").innerText(), /roll adjustment/i);
  await click("Disadvantage");
  assert.equal(await net.innerText(), "Normal roll");
  await help.uncheck();
  assert.equal(await net.innerText(), "Disadvantage 1");
  await click("Disadvantage");
  assert.equal(await net.innerText(), "Disadvantage 2");
  await page.getByRole("button", { name: "Roll 3d10" }).waitFor();
  await click("Advantage");
  await help.check();
  await click("Reset");
  assert(await help.isChecked());
  const preview = page.getByRole("button", { name: "Roll Damage", exact: true });
  assert.equal(await preview.count(), 0);
  assert.equal(await page.getByRole("button", { name: "Roll 2d10", exact: true }).count(), 1);
  await click("Cancel");
  await click("Unequip Battleaxe");
  assert.equal(await page.getByRole("button", { name: "Attack · Battleaxe" }).count(), 0);
  await page.getByRole("heading", { name: "Triggered effects", exact: true }).waitFor();
  await page.locator(".mechanic").getByText("Take Damage · Insufficient Fury Dice").waitFor();
  const rageUses = page
    .locator(".mechanic")
    .filter({ has: page.getByRole("button", { name: "Rage", exact: true }) })
    .getByText("1 / 1 remaining · Turn", { exact: true });
  await rageUses.waitFor();
  const chooseDefault = async (value) => {
    await click("Settings");
    await page.getByLabel("Default rolling method").selectOption(value);
    await click("Save settings");
  };
  const spendOption = page.getByRole("checkbox", { name: "Spend Fury Dice" });
  await resource("Take Damage");
  assert.equal(await spendOption.count(), 0);
  await click("Cancel");
  await chooseDefault("ask");
  await click("Rage");
  await page.getByRole("button", { name: "Roll 1d4", exact: true }).waitFor();
  await click("Cancel");
  await chooseDefault("manual");
  await click("Rage");
  await page.locator("dialog [name=face]").fill("4");
  await click("Confirm results");
  await page.locator("dialog").getByText("Granted by Rage", { exact: true }).waitFor();
  const held = Number(await page.locator("dialog .die-face b").innerText());
  assert.equal(held, 4);
  await click("Apply");
  const die = page.locator("main .held-dice .die-face b");
  assert.equal(await die.innerText(), String(held));
  assert.equal(await page.getByRole("button", { name: "−1 HP" }).count(), 0);
  await page.getByLabel("Hit points options").click();
  await click("Override value…");
  await page.getByLabel("New value").fill("0");
  await click("Override");
  await page.getByText("Dying", { exact: true }).first().waitFor();
  assert.equal(await die.innerText(), "4");
  await resource("Heal");
  await page.getByLabel("Healing", { exact: true }).fill("20");
  await confirmResource();
  await page.getByLabel("Actions options").click();
  await click("Override value…");
  await page.getByLabel("New value").fill("2");
  await click("Override");
  await resource("Take Damage");
  await page.getByLabel("Amount", { exact: true }).fill("14");
  await page.getByRole("combobox", { name: "Type", exact: true }).selectOption("Slashing");
  await click("+ Add damage type");
  await page.getByLabel("Amount", { exact: true }).last().fill("8");
  await page.getByRole("combobox", { name: "Type", exact: true }).last().selectOption("Fire");
  await page.getByText("Gain Dying", { exact: true }).waitFor();
  await page.getByText("End Raging", { exact: true }).waitFor();
  assert.equal(await spendOption.isChecked(), false);
  await spendOption.check();
  assert(await page.locator("dialog .primary").isDisabled());
  await page.getByRole("checkbox", { name: "Die 1, rolled 4" }).check();
  await page.getByText("Hit points · 20 → 2", { exact: true }).waitFor();
  await page.setViewportSize({ width: 375, height: 800 });
  assert(await page.locator("dialog").evaluate((el) => el.scrollWidth <= el.clientWidth));
  await screen("damage");
  await page.setViewportSize({ width: 1280, height: 860 });
  await click("Cancel");
  assert.equal(await die.innerText(), "4");
  await page.getByLabel("Fury Dice options").click();
  await click("Override value…");
  await click("Add die");
  await page.locator("dialog [data-die]").last().fill("3");
  await click("Override");
  assert.equal(await die.count(), 2);
  await page.getByLabel("Fury Dice options").click();
  await click("Override value…");
  await page.getByRole("button", { name: "Remove", exact: true }).last().click();
  await click("Override");
  assert.equal(await die.count(), 1);
  await click("Equip Battleaxe");
  await click("Attack · Battleaxe");
  assert.equal(await help.isChecked(), false);
  assert((await damage.innerText()).includes("+ " + held + " (d4) Fury Dice"));
  await damage.click();
  await math.getByText("Rage · Fury Dice").waitFor();
  assert.equal(((await page.locator("dialog").innerText()).match(/Damage bonus/g) ?? []).length, 1);
  const expanded = await page.locator("dialog [data-roll-breakdown]").innerText();
  for (const label of [/1d10/g, /Fury Dice/g, /Owner · Strength/g])
    assert.equal((expanded.match(label) ?? []).length, 1, expanded);
  if (process.env.SHOTS)
    await page
      .locator("dialog [data-roll-breakdown]")
      .screenshot({ path: process.env.SHOTS + "/breakdown.png" });
  assert.equal(await preview.count(), 0);
  await click("Close");
  await page.getByText("Actions · 2 / 3", { exact: true }).waitFor();
  await click("Attack · Battleaxe");
  await page.evaluate(() => {
    window.originalRandom = Math.random;
    Math.random = () => 0.5;
  });
  assert.equal(await page.getByLabel("Rolling method", { exact: true }).inputValue(), "manual");
  await click("Roll 1d10");
  await field("face").fill("10");
  await click("Confirm results");
  await page.locator("dialog .roll-face.selected").getByText("Primary").waitFor();
  await page.getByLabel("Rolling method", { exact: true }).selectOption("digital");
  await click("Roll 1d10");
  const breakdown = await page.locator("dialog").innerText();
  assert(breakdown.includes("Fury Dice d4 · " + held));
  assert.equal(await page.locator("dialog .calculation-total").innerText(), "Total " + (18 + held));
  await click("Apply");
  await click("Attack · Battleaxe");
  assert.equal(await net.innerText(), "Disadvantage 1");
  await help.check();
  assert.equal(await net.innerText(), "Normal roll");
  assert.match(await balance.innerText(), /Rushed attack -1/);
  assert.match(await balance.innerText(), /Help from an ally \+1/);
  await page.getByRole("button", { name: "Roll 1d10" }).waitFor();
  await help.uncheck();
  await click("Advantage");
  assert.equal(await net.innerText(), "Normal roll");
  await click("Cancel");
  await click("Attack · Battleaxe");
  assert.equal(await net.innerText(), "Disadvantage 1");
  await page.evaluate(() => {
    Math.random = () => 0;
  });
  await page.getByLabel("Rolling method", { exact: true }).selectOption("digital");
  await click("Roll 2d10");
  await page.getByRole("heading", { name: "Miss", exact: true }).waitFor();
  assert.equal(await page.locator("dialog .calculation-total").innerText(), "Total 0");
  await page.evaluate(() => {
    Math.random = window.originalRandom;
  });
  assert.equal(await page.locator("dialog .dropped").count(), 1);
  await click("Apply");
  await chooseDefault("digital");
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
  await rageUses.waitFor();
  await page.getByText("Actions · 2 / 3", { exact: true }).waitFor();
  await resource("Take Damage");
  await confirmResource();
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
    await field("nimble.hero.mage.level3.path.choose").selectOption({ label: "Chaos" });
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
  assert.equal(file.character.state.values["nimble.hero.berserker.furyDice.current"].length, 1);
  assert.equal(file.character.state.values["nimble.hero.berserker.furyDice.current"][0].result, held);
  await page.reload();
  await click("My characters");
  await click("River Storm · Level 3");
  assert.equal(await die.innerText(), String(held));
  await click("End turn");
  await click("Apply");
  await click("Start turn");
  await click("Roll 1d4");
  await click("Apply");
  assert.equal(await die.count(), 2);
  await click("Rage");
  await click("Roll 1d4");
  const choices = page.locator("dialog .dice-picker input");
  assert.equal(await choices.count(), 3);
  const newest = await page.locator("dialog .dice-picker .die-face b").last().innerText();
  await choices.nth(0).check();
  await choices.nth(1).uncheck();
  await choices.nth(2).check();
  await click("Apply");
  assert.deepEqual(await die.allInnerTexts(), [String(held), newest]);
  await resource("Take Damage");
  await page.getByLabel("Amount", { exact: true }).fill("12");
  await spendOption.check();
  await page.locator("dialog .dice-picker input").nth(0).check();
  await page.locator("dialog .dice-picker input").nth(1).check();
  await page.getByText("Fury Dice · 2 → 0", { exact: true }).waitFor();
  await spendOption.uncheck();
  assert.equal(await page.getByText("Fury Dice · 2 → 0", { exact: true }).count(), 0);
  await click("Cancel");
  await click("Spend Fury Dice");
  assert(await page.locator("dialog .primary").isDisabled());
  await choices.nth(0).check();
  await page.getByText("Fury Dice · 2 → 1", { exact: true }).waitFor();
  await choices.nth(1).check();
  await page.getByText("Fury Dice · 2 → 0", { exact: true }).waitFor();
  assert.match(await page.locator("dialog .change-preview").innerText(), /Damage reduction · [0-9]+/);
  await click("Cancel");
  assert.deepEqual(await die.allInnerTexts(), [String(held), newest]);
  await click("Spend Fury Dice");
  await choices.nth(0).check();
  await choices.nth(1).check();
  await click("Apply");
  assert.equal(await die.count(), 0);
  assert(await page.getByRole("button", { name: "Spend Fury Dice", exact: true }).isDisabled());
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
      await field("nimble.hero.mage.level3.path.choose").selectOption({ label: "Chaos" });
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
  await click("Export JSON");
  const bundled = JSON.parse(await readFile(await (await exporting).path()));
  assert.equal(bundled.document.kind, "ruleset");
  assert.equal(bundled.character, undefined);
  for (const source of Object.values(bundled.rules.sources)) {
    assert.equal(source.license.id, "Nimble-3rd-Party-Creator-License-2.0");
    assert.match(source.license.attribution, /Nimble rules pack is an independent product/);
  }
  await click("New character");
  await page.getByRole("heading", { name: "Choose your class" }).waitFor();

  // Equipment stores its own supply while unequipped and after a cancelled miss.
  const stack = structuredClone(equipped);
  stack.document.id = "hero.javelins";
  const javelins = Object.values(stack.character.build.instances).find(
    (i) => i.definitionRef === weapon.definitionRef,
  );
  javelins.definitionRef = "nimble.weapon.javelins";
  javelins.links["nimble.heldBy"] = stack.document.id;
  await page.locator("#import").setInputFiles({
    name: "javelins.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(stack)),
  });
  const stock = page.locator(".equipment-item").filter({ hasText: "Javelins" });
  for (const submit of ["Cancel", "Apply"]) {
    assert.match(await stock.innerText(), /Ammunition · 4 \/ 4/);
    await click("Attack · Javelins");
    await page.getByLabel("Rolling method", { exact: true }).selectOption("manual");
    await click("Roll 1d6");
    await field("face").fill("1");
    await click("Confirm results");
    await page.locator("dialog").getByText("Ammunition · 4 → 3").waitFor();
    await click(submit);
  }
  assert.match(await stock.innerText(), /Ammunition · 3 \/ 4/);
  await click("Unequip Javelins");
  await click("Restock");
  await confirmResource();
  assert.match(await stock.innerText(), /Ammunition · 4 \/ 4/);
  await page.getByLabel("Ammunition options").click();
  await click("Override value…");
  await page.getByLabel("New value").fill("0");
  await click("Override");
  await click("Equip Javelins");
  assert(await page.getByRole("button", { name: "Attack · Javelins" }).isDisabled());

  // One button per group, including chained follow-ups. No spend until Apply.
  const rapier = structuredClone(equipped);
  rapier.document.id = "hero.rapier";
  const blade = Object.values(rapier.character.build.instances).find(
    (i) => i.definitionRef === weapon.definitionRef,
  );
  blade.definitionRef = "nimble.weapon.rapier";
  blade.links["nimble.heldBy"] = rapier.document.id;
  await page.locator("#import").setInputFiles({
    name: "rapier.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(rapier)),
  });
  await page.setViewportSize({ width: 390, height: 840 });
  await click("Attack · Rapier");
  await click("Advantage");
  assert.equal(await net.innerText(), "Advantage 1");
  assert.equal(await balance.locator(".balance-plan").innerText(), "Roll 3d4 · drop the lowest");
  if (process.env.SHOTS) await page.locator("dialog").screenshot({ path: process.env.SHOTS + "/adjust.png" });
  await page.getByLabel("Rolling method", { exact: true }).selectOption("manual");
  await click("Roll 3d4");
  for (const [i, n] of ["2", "4", "2"].entries()) await page.locator("dialog [name=face]").nth(i).fill(n);
  await click("Confirm results");
  assert.deepEqual(await page.locator("dialog .roll-face small").allTextContents(), [
    "Dropped",
    "Primary",
    "Kept",
  ]);
  await field("face").fill("4");
  await click("Confirm results");
  assert.equal(await page.locator("dialog .roll-group").count(), 2);
  assert(await page.locator("dialog").evaluate((el) => el.scrollWidth <= el.clientWidth));
  if (process.env.SHOTS) await page.locator("dialog").screenshot({ path: process.env.SHOTS + "/rapier.png" });
  await field("face").fill("2");
  await click("Confirm results");
  assert.equal(await page.locator("dialog .roll-group").count(), 3);
  await click("Cancel");
  await page.getByText("Actions · 3 / 3", { exact: true }).waitFor();
  await page.setViewportSize({ width: 1140, height: 820 });

  // Import a separate homebrew character with a choice of two unequal scores.
  equipped.document.id = "hero.flexible";
  equipped.character.identity.displayName = "Flexible";
  weapon.links["nimble.heldBy"] = equipped.document.id;
  equipped.character.baseValues["nimble.stat.DEX"] = -1;
  equipped.rules.definitions["nimble.hero"].mechanics = [
    ...equipped.rules.definitions["nimble.hero"].mechanics,
    {
      kind: "modify",
      attached: true,
      definitionRef: "nimble.weapon.attack",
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
  await click("Grapple");
  const grapple = page.locator("dialog");
  const saveDC = grapple.locator('[data-value="nimble.grapple.dc"] summary b');
  assert.equal(await saveDC.innerText(), "12");
  await grapple.getByRole("combobox", { name: "Your grapple stat" }).selectOption("DEX");
  await grapple.getByRole("combobox", { name: "Target size relative to you" }).selectOption("Larger");
  assert.equal(await saveDC.innerText(), "9");
  assert.match(await grapple.innerText(), /You gain Riding/);
  await click("Cancel");
  await click("Attack · Battleaxe");
  assert.equal(
    await page.locator("dialog select[data-action-input]").count(),
    1,
    await page.locator("dialog").innerText(),
  );
  const stat = page.getByRole("combobox", { name: "Attack stat", exact: true });
  assert.equal(await stat.inputValue(), "STR");
  await stat.selectOption("DEX");
  assert.match(await damage.innerText(), /1d10 − 1 Slashing/);
  await damage.click();

  await math.getByText("Owner · Dexterity", { exact: false }).first().waitFor();
  assert.equal(await preview.count(), 0);
  await page.evaluate(() => {
    window.originalRandom = Math.random;
    Math.random = () => 0.5;
  });
  await click("Roll 1d10");
  assert.match(await page.locator("dialog").innerText(), /Slashing · d10[\s\S]*-1 = 5/);
  await click("Close");
  await click("Attack · Battleaxe");
  assert.equal(await stat.inputValue(), "STR");
  await click("Close");

  // A target-dependent option is offered only after the roll. Cancel leaves the turn untouched.
  const heroContributions = equipped.rules.definitions["nimble.hero"].contributions;
  equipped.rules.definitions["nimble.hero"].contributions = [
    ...heroContributions,
    {
      id: "test",
      name: "Choose face",
      protocolRef: "nimble.protocol.attack",
      stage: "afterRoll",
      participation: "optional",
      dieOperations: [{ operation: "set", target: "primary", input: true }],
      costs: { "rolemodel.context.owner.nimble.actions.current": { kind: "literal", value: 1 } },
    },
  ];
  equipped.document.id = "hero.optin";
  weapon.links["nimble.heldBy"] = equipped.document.id;
  await page.locator("#import").setInputFiles({
    name: "optin.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(equipped)),
  });
  const face = page.getByRole("combobox", { name: "Choose face" });
  await click("Attack · Battleaxe");
  assert.equal(await face.count(), 0);
  await click("Roll 1d10");
  assert.equal(await face.inputValue(), "");
  await face.selectOption("10");
  await click("Cancel");
  await page.getByText("Actions · 3 / 3", { exact: true }).waitFor();
  await click("Attack · Battleaxe");
  await click("Roll 1d10");
  assert.equal(await face.inputValue(), "");
  await face.selectOption("10");
  await click("Continue");
  await click("Roll 1d10");
  await page.getByRole("heading", { name: "Critical hit", exact: true }).waitFor();
  assert.equal(await page.locator("dialog .roll-group").last().locator(".roll-face b").innerText(), "6");
  await click("Apply");
  await page.getByText("Actions · 1 / 3", { exact: true }).waitFor();
  await page.evaluate(() => {
    Math.random = window.originalRandom;
  });
  equipped.rules.definitions["nimble.hero"].contributions = heroContributions;

  // An independently rollable property keeps its control.
  const attackDef = equipped.rules.definitions["nimble.weapon.attack"];
  attackDef.conformsTo = attackDef.conformsTo.filter((id) => id !== "nimble.protocol.attackRoll");
  delete attackDef.capability.roll;
  equipped.document.id = "hero.standalone";
  weapon.links["nimble.heldBy"] = equipped.document.id;
  await page.locator("#import").setInputFiles({
    name: "standalone.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(equipped)),
  });
  await click("Attack · Battleaxe");
  await click("Roll Damage");
  assert.match(await page.locator("dialog [role=status]").innerText(), /Slashing \[\d+\] \+ 2 = \d+/);
  await click("Cancel");
  const monster = JSON.parse(await readFile(ruleset));
  monster.document = { ...monster.document, kind: "character", id: "test.monster" };
  monster.character = {
    identity: { displayName: "Monster turn" },
    baseValues: {},
    state: { values: {} },
    build: { typeRefs: ["nimble.monster"], origins: [], instances: {} },
  };
  await page.locator("#import").setInputFiles({
    name: "monster.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(monster)),
  });
  await page.getByRole("heading", { name: "Monster actions", exact: true }).waitFor();
  for (const name of ["Grapple", "Unarmed Strike", "Defend", "Hide", "Help"])
    assert.equal(await page.getByRole("button", { name, exact: true }).count(), 0);
  await click("Move");
  await click("Apply");
  assert(await page.getByRole("button", { name: "Move", exact: true }).isDisabled());
  await click("Retry save instead of attacking");
  await page.getByLabel("Rolling method", { exact: true }).selectOption("digital");
  await click("Roll 1d20");
  await click("Apply");
  assert(await page.getByRole("button", { name: "Move instead of attacking", exact: true }).isDisabled());
  await click("Start turn");
  await click("Apply");
  assert(await page.getByRole("button", { name: "Move", exact: true }).isEnabled());
});
console.log("Nimble browser checks passed.");
