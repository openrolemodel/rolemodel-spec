// Read local source books during an explicit import. Never serve the repository or raw reference files.
import { readFileSync, existsSync } from "node:fs";

import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { root } from "../rolemodel.mjs";

const base = pathToFileURL(
  resolve(process.env.NIMBLE_BOOKS || resolve(root, "_references/nimble/json/official")) + "/",
);
function load(path) {
  const book = JSON.parse(readFileSync(new URL(path + ".json", base), "utf8"));
  return book.data.map((row) => row.attributes);
}

export function catalog() {
  const required = ["heroes/classes", "heroes/subclasses", "core/ancestries", "core/backgrounds"];
  if (!process.env.ROLEMODEL_SAMPLE && required.every((name) => existsSync(new URL(name + ".json", base))))
    return {
      classes: load("heroes/classes"),
      subclasses: load("heroes/subclasses"),
      ancestries: load("core/ancestries"),
      backgrounds: load("core/backgrounds"),
    };
  // A clean checkout can exercise the builder without the optional local source books.
  const levels = Array.from({ length: 20 }, (_, i) => ({ level: i + 1, abilities: [] }));
  levels[0].abilities.push({ name: "Rage", description: "Build up Fury Dice in battle." });
  levels[0].abilities.push({
    name: "That all you got?!",
    description: "Spend Fury Dice to reduce incoming damage when attacked.",
  });
  for (const level of [4, 8, 12, 16]) {
    levels[level - 1].abilities.push({ name: "Key Stat Increase", description: "Increase STR or DEX." });
    levels[level].abilities.push({ name: "Secondary Stat Increase", description: "Increase INT or WIL." });
  }
  return {
    sample: true,
    classes: [
      {
        name: "Berserker",
        keyStats: ["STR", "DEX"],
        startingHp: 20,
        hitDie: "d12",
        startingGear: ["Battleaxe", "Rations", "Rope"],
        levels,
        abilityLists: [],
      },
    ],
    subclasses: [{ name: "Mountainheart", className: "Berserker", levels: [] }],
    ancestries: [
      { name: "Human", abilities: [{ name: "Tenacious", description: "+1 to all skills and Initiative." }] },
      {
        name: "Dwarf",
        abilities: [
          {
            name: "Stout",
            description:
              "Two extra Hit Dice, one extra maximum Wound and one less Speed. Speak Dwarvish at INT 0 or higher.",
          },
        ],
      },
    ],
    backgrounds: [{ name: "Wanderer", description: "Sample background. Record your history in Notes." }],
  };
}
