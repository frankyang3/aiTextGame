import express from "express";
import path from "path";
import fs from "fs";
import dotenv from "dotenv";
import { createProvider, Message } from "./ai";
import { DATA_DIR } from "./tools";

dotenv.config();

// ── Ensure data files exist ─────────────────────────────────────

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR);

const DEFAULT_STATE = {
  stats: {
    hp: 100, gold: 0, level: 1, xp: 0, 
    strength: 14,
    agility: 10,
    intelligence: 7,
  },
  inventory: [] as string[],
  turnCount: 0,


};

const defaults: Record<string, string> = {
  "gamestate.json": JSON.stringify(DEFAULT_STATE, null, 2),
  "ainotes.txt": "(Game Master notes — scratchpad for story tracking)",
  "majorEvents.txt": "(Major event log — append-only history)",
  "config.txt":
    "Setting: Default config file. Keep info that is called at the start here",
  "lore.txt": `## WORLD\nDefault lore file`,
};

for (const [file, content] of Object.entries(defaults)) {
  const p = path.join(DATA_DIR, file);
  if (!fs.existsSync(p)) fs.writeFileSync(p, content);
}

// ── Load system prompt from file ────────────────────────────────

const SYSTEM_PROMPT_PATH = path.join(process.cwd(), "systemprompt.txt");
if (!fs.existsSync(SYSTEM_PROMPT_PATH)) {
  console.error("ERROR: systemprompt.txt not found in project root.");
  process.exit(1);
}
const SYSTEM_PROMPT = fs.readFileSync(SYSTEM_PROMPT_PATH, "utf-8");
console.log(`Loaded system prompt (${SYSTEM_PROMPT.length} chars)`);

// ── Persistence helpers ─────────────────────────────────────────

const HISTORY_PATH = path.join(DATA_DIR, "history.json");
const LAST_RESPONSE_PATH = path.join(DATA_DIR, "lastResponse.json");

function loadHistory(): Message[] {
  try {
    if (fs.existsSync(HISTORY_PATH)) {
      const data = JSON.parse(fs.readFileSync(HISTORY_PATH, "utf-8"));
      console.log(`Restored ${data.length} history messages from disk`);
      return data;
    }
  } catch (err) {
    console.error("Failed to load history, starting fresh:", err);
  }
  return [];
}

function saveHistory(hist: Message[]) {
  fs.writeFileSync(HISTORY_PATH, JSON.stringify(hist, null, 2));
}

function saveLastResponse(data: any) {
  fs.writeFileSync(LAST_RESPONSE_PATH, JSON.stringify(data, null, 2));
}

function loadLastResponse(): any | null {
  try {
    if (fs.existsSync(LAST_RESPONSE_PATH)) {
      return JSON.parse(fs.readFileSync(LAST_RESPONSE_PATH, "utf-8"));
    }
  } catch { }
  return null;
}

// ── App setup ───────────────────────────────────────────────────

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const provider = createProvider();
let history: Message[] = loadHistory();

const MAX_HISTORY = 20;
const LORE_REFRESH_INTERVAL = 5;

function trimHistory(hist: Message[]): Message[] {
  if (hist.length <= MAX_HISTORY) return hist;
  let trimmed = hist.slice(-MAX_HISTORY);
  const firstUserIdx = trimmed.findIndex((m) => m.role === "user");
  if (firstUserIdx > 0) {
    trimmed = trimmed.slice(firstUserIdx);
  } else if (firstUserIdx === -1) {
    trimmed = [];
  }
  return trimmed;
}

// ── Routes ──────────────────────────────────────────────────────

app.get("/api/state", (_req, res) => {
  try {
    const state = JSON.parse(
      fs.readFileSync(path.join(DATA_DIR, "gamestate.json"), "utf-8")
    );
    res.json(state);
  } catch {
    res.json(DEFAULT_STATE);
  }
});

app.get("/api/session", (_req, res) => {
  const last = loadLastResponse();
  if (last && history.length > 0) {
    res.json({ active: true, ...last });
  } else {
    res.json({ active: false });
  }
});

app.post("/api/action", async (req, res) => {
  try {
    const { choice } = req.body;

    const currentState = JSON.parse(
      fs.readFileSync(path.join(DATA_DIR, "gamestate.json"), "utf-8")
    );
    const currentTurn = currentState.turnCount || 0;

    const needsLoreRefresh =
      currentTurn > 0 && currentTurn % LORE_REFRESH_INTERVAL === 0;

    if (choice) {
      const loreTag = needsLoreRefresh
        ? `\n\n[LORE REFRESH — It has been several turns. Call get_lore to refresh character and world details before writing your response.]`
        : "";
      history.push({ role: "user", content: choice + loreTag });
    } else {
      history.push({
        role: "user",
        content:
          "Start the game. Read the config and lore for the setting, then present the opening scene. Remember to provide the output in the specified format",
      });
    }

    history = trimHistory(history);

    const response = await provider.chat(SYSTEM_PROMPT, history);
    history.push({ role: "assistant", content: JSON.stringify(response) });

    saveHistory(history);

    const state = JSON.parse(
      fs.readFileSync(path.join(DATA_DIR, "gamestate.json"), "utf-8")
    );
    state.turnCount = (state.turnCount || 0) + 1;
    fs.writeFileSync(
      path.join(DATA_DIR, "gamestate.json"),
      JSON.stringify(state, null, 2)
    );

    const responseData = {
      passage: response.passage,
      choices: response.choices,
      stats: state.stats,
      inventory: state.inventory,
      turnCount: state.turnCount,
    };

    saveLastResponse(responseData);

    res.json(responseData);
  } catch (err: any) {
    console.error("Action error:", err);
    res.status(500).json({ error: err.message || "Something went wrong" });
  }
});

app.post("/api/reset", (_req, res) => {
  history = [];
  fs.writeFileSync(
    path.join(DATA_DIR, "gamestate.json"),
    JSON.stringify(DEFAULT_STATE, null, 2)
  );
  fs.writeFileSync(
    path.join(DATA_DIR, "ainotes.txt"),
    "(Game Master notes — scratchpad for story tracking)"
  );
  fs.writeFileSync(
    path.join(DATA_DIR, "majorEvents.txt"),
    "(Major event log — append-only history)"
  );
  // Clear persisted session
  if (fs.existsSync(HISTORY_PATH)) fs.unlinkSync(HISTORY_PATH);
  if (fs.existsSync(LAST_RESPONSE_PATH)) fs.unlinkSync(LAST_RESPONSE_PATH);
  // config.txt and lore.txt intentionally preserved across resets
  res.json({ ok: true });
});

// ── Start ───────────────────────────────────────────────────────

const HOST = process.env.HOST || "localhost";
const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, HOST, () => console.log(`http://${HOST}:${PORT}`));