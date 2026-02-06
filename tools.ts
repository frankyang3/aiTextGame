import fs from "fs";
import path from "path";

export const DATA_DIR = path.join(__dirname, "data");

// ── Tool definitions (provider-agnostic) ────────────────────────

export const toolDefinitions = [
  {
    name: "get_game_state",
    description:
      "Read the current game state including player stats and inventory.",
    parameters: { type: "object" as const, properties: {}, required: [] },
  },
  {
    name: "update_stats",
    description:
      "Update one or more player stats. Pass an object of stat_name: new_value pairs.",
    parameters: {
      type: "object" as const,
      properties: {
        stats: {
          type: "object",
          description:
            'Object with stat names as keys and new values, e.g. {"hp": 90, "gold": 15}',
        },
      },
      required: ["stats"],
    },
  },
  {
    name: "update_inventory",
    description: "Add or remove items from the player inventory.",
    parameters: {
      type: "object" as const,
      properties: {
        add: {
          type: "array",
          items: { type: "string" },
          description: "Items to add",
        },
        remove: {
          type: "array",
          items: { type: "string" },
          description: "Items to remove",
        },
      },
      required: [],
    },
  },
  {
    name: "get_notes",
    description: "Read your own game-master scratchpad / notes.",
    parameters: { type: "object" as const, properties: {}, required: [] },
  },
  {
    name: "save_notes",
    description:
      "Overwrite your game-master notes. Use this to track the current scene, active NPCs, and recent events. Keep under 300 words — move significant events to major_events before pruning.",
    parameters: {
      type: "object" as const,
      properties: {
        notes: {
          type: "string",
          description: "The full notes content to save",
        },
      },
      required: ["notes"],
    },
  },
  {
    name: "get_major_events",
    description:
      "Read the append-only log of significant story events (NPC deaths, quest completions, world-level changes). Check this every 5 turns or when you need historical context beyond your scratchpad.",
    parameters: { type: "object" as const, properties: {}, required: [] },
  },
  {
    name: "save_major_event",
    description:
      'Append a single major event to the log. Use format: "Turn N: Brief description." Call this when a named NPC dies or fundamentally changes, a quest completes or fails, a major location is destroyed or altered, or a political/world shift occurs.',
    parameters: {
      type: "object" as const,
      properties: {
        event: {
          type: "string",
          description:
            'The event entry to append, e.g. "Turn 12: Captain Voss was killed by the dragon in the siege of Thornwall."',
        },
      },
      required: ["event"],
    },
  },
  {
    name: "get_config",
    description: "Read the game setting / configuration file.",
    parameters: { type: "object" as const, properties: {}, required: [] },
  },
  {
    name: "get_lore",
    description:
      "Read the world lore document containing character backstories, world rules, relationships, and established facts. Call this on turn 1, whenever the server reminds you, or any time you are unsure about a character or world detail.",
    parameters: {
      type: "object" as const,
      properties: {
        section: {
          type: "string",
          description:
            'Optional: request a specific section by name (e.g. "characters", "world", "timeline"). Leave empty to get the full lore document.',
        },
      },
      required: [],
    },
  },
];

// ── Helpers ──────────────────────────────────────────────────────

function readJSON(file: string) {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), "utf-8"));
}
function writeJSON(file: string, data: any) {
  fs.writeFileSync(path.join(DATA_DIR, file), JSON.stringify(data, null, 2));
}
function readText(file: string): string {
  const p = path.join(DATA_DIR, file);
  if (!fs.existsSync(p)) return "";
  return fs.readFileSync(p, "utf-8");
}
function writeText(file: string, content: string) {
  fs.writeFileSync(path.join(DATA_DIR, file), content);
}
function appendText(file: string, content: string) {
  fs.appendFileSync(path.join(DATA_DIR, file), content);
}

// ── Lore section parser ─────────────────────────────────────────

function extractLoreSection(fullLore: string, section: string): string {
  const regex = new RegExp(
    `^##\\s*${section}.*$([\\s\\S]*?)(?=^##\\s|\\Z)`,
    "mi"
  );
  const match = fullLore.match(regex);
  if (match) {
    return match[0].trim();
  }
  const lines = fullLore.split("\n");
  const startIdx = lines.findIndex((l) =>
    l.toLowerCase().includes(section.toLowerCase())
  );
  if (startIdx === -1) {
    return `Section "${section}" not found. Returning full lore.\n\n${fullLore}`;
  }
  let endIdx = lines.findIndex(
    (l, i) => i > startIdx && /^##\s/.test(l)
  );
  if (endIdx === -1) endIdx = lines.length;
  return lines.slice(startIdx, endIdx).join("\n").trim();
}

// ── Tool executor ───────────────────────────────────────────────

export function executeTool(name: string, args: any): string {
  try {
    switch (name) {
      case "get_game_state":
        return JSON.stringify(readJSON("gamestate.json"));

      case "update_stats": {
        console.log("STATS UPDATED")
        const state = readJSON("gamestate.json");
        const { turnCount, ...safeStats } = args.stats || {};
        Object.assign(state.stats, safeStats);
        writeJSON("gamestate.json", state);
        return JSON.stringify({ ok: true, stats: state.stats });
      }

      case "update_inventory": {
        console.log("INVENTORY UPDATED")
        const state = readJSON("gamestate.json");
        if (args.add) {
          state.inventory.push(...args.add);
        }
        if (args.remove) {
          for (const item of args.remove) {
            const idx = state.inventory.indexOf(item);
            if (idx !== -1) state.inventory.splice(idx, 1);
          }
        }
        writeJSON("gamestate.json", state);
        return JSON.stringify({ ok: true, inventory: state.inventory });
      }

      case "get_notes": {
        console.log("NOTES FETCHED")
        const notes = readText("ainotes.txt");
        return notes || "(No notes yet.)";
      }

      case "save_notes":
        console.log("NOTES SAVED")
        writeText("ainotes.txt", args.notes);
        return "Notes saved.";

      case "get_major_events": {
        console.log("MAJOR EVENT FETCHED")
        const events = readText("majorEvents.txt");
        return events || "(No major events recorded yet.)";
      }

      case "save_major_event": {
        console.log("MAJOR EVENT SAVED")
        const existing = readText("majorEvents.txt");
        const separator = existing.endsWith("\n") || !existing ? "" : "\n";
        appendText("majorEvents.txt", separator + args.event + "\n");
        return "Major event recorded.";
      }

      case "get_config": {
        console.log("CONFIG FETCHED")
        const config = readText("config.txt");
        return (
          config ||
          "No config file found. Invent a compelling fantasy setting."
        );
      }

      case "get_lore": {
        console.log("LORE FETCHED")
        const lore = readText("lore.txt");
        if (!lore) {
          return "No lore file found. Use config and notes as your only reference.";
        }
        if (args.section) {
          return extractLoreSection(lore, args.section);
        }
        return lore;
      }

      default:
        return JSON.stringify({ error: `Unknown tool: ${name}` });
    }
  } catch (err: any) {
    return JSON.stringify({ error: `Tool '${name}' failed: ${err.message}` });
  }
}