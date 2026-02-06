import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { toolDefinitions, executeTool } from "./tools";

// ── Shared types ────────────────────────────────────────────────

export interface GameResponse {
  passage: string;
  choices: string[];
}

export interface Message {
  role: "user" | "assistant";
  content: string;
}

interface AIProvider {
  chat(systemPrompt: string, messages: Message[]): Promise<GameResponse>;
}

const MAX_TOOL_ROUNDS = 10;
const TOOL_USE_ENABLED = true;
// ── Parse the AI's final text into structured game data ─────────

function parseGameResponse(text: string): GameResponse {
  try {
    const jsonMatch =
      text.match(/```json\s*([\s\S]*?)\s*```/) ||
      text.match(/(\{[\s\S]*"passage"[\s\S]*"choices"[\s\S]*\})/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[1] || jsonMatch[0]);
      if (parsed.passage && Array.isArray(parsed.choices)) return parsed;
    }
  } catch {}
  // Fallback — treat entire text as the passage
  return { passage: text, choices: ["Continue…"] };
}

// ── Claude provider ─────────────────────────────────────────────

function claudeTools(): Anthropic.Tool[] {
  if(!TOOL_USE_ENABLED) return [];
  return toolDefinitions.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters as any,
  }));
}

class ClaudeProvider implements AIProvider {
  private client: Anthropic;
  private model: string;

  constructor() {
    const baseURL = process.env.ANTHROPIC_BASE_URL;
    const isPoe = baseURL?.includes("poe.com");

    if (isPoe) {
      const poeKey = process.env.POE_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN;
      if (!poeKey) throw new Error("POE_API_KEY or ANTHROPIC_AUTH_TOKEN required for Poe");
      this.client = new Anthropic({
        authToken: poeKey,
        baseURL: baseURL,
      });
    } else {
      this.client = new Anthropic({
        apiKey: process.env.ANTHROPIC_API_KEY,
        baseURL: baseURL || "https://api.anthropic.com",
      });
    }

    this.model = process.env.ANTHROPIC_MODEL || "claude-sonnet-4-20250514";
  }

  async chat(systemPrompt: string, messages: Message[]): Promise<GameResponse> {
    const msgs: Anthropic.MessageParam[] = messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    let rounds = 0;
    let response = await this.client.messages.create({
      model: this.model,
      max_tokens: 8192,
      system: systemPrompt,
      tools: claudeTools(),
      messages: msgs,
    });

    while (response.stop_reason === "tool_use" && rounds < MAX_TOOL_ROUNDS) {
      rounds++;
      const toolBlocks = response.content.filter(
        (b): b is Anthropic.ContentBlock & { type: "tool_use" } =>
          b.type === "tool_use"
      );

      msgs.push({ role: "assistant", content: response.content as any });
      msgs.push({
        role: "user",
        content: toolBlocks.map((t) => ({
          type: "tool_result" as const,
          tool_use_id: t.id,
          content: executeTool(t.name, t.input),
        })),
      });

      response = await this.client.messages.create({
        model: this.model,
        max_tokens: 8192,
        system: systemPrompt,
        tools: claudeTools(),
        messages: msgs,
      });
    }

    const textBlock = response.content.find((b) => b.type === "text") as any;
    return parseGameResponse(textBlock?.text ?? "");
  }
}

// ── OpenAI-compatible provider (Grok, Ollama, etc.) ─────────────

function openaiTools(): OpenAI.Chat.Completions.ChatCompletionTool[] {
  if(!TOOL_USE_ENABLED) return [];
  return toolDefinitions.map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters as any,
    },
  }));
}

class OpenAICompatibleProvider implements AIProvider {
  private client: OpenAI;
  private model: string;

  constructor() {
    this.client = new OpenAI({
      baseURL: process.env.OPENAI_BASE_URL || "https://api.x.ai/v1",
      apiKey: process.env.OPENAI_API_KEY,
    });
    this.model = process.env.OPENAI_MODEL || "grok-2";
  }

  async chat(systemPrompt: string, messages: Message[]): Promise<GameResponse> {
    const msgs: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: "system", content: systemPrompt },
      ...messages.map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      })),
    ];

    let rounds = 0;
    let response = await this.client.chat.completions.create({
      model: this.model,
      max_tokens: 8192,
      messages: msgs,
      tools: openaiTools(),
    });
    let msg = response.choices[0].message;

    while (msg.tool_calls?.length && rounds < MAX_TOOL_ROUNDS) {
      rounds++;
      msgs.push(msg as any);

      for (const tc of msg.tool_calls) {
        const args = JSON.parse(tc.function.arguments);
        msgs.push({
          role: "tool",
          tool_call_id: tc.id,
          content: executeTool(tc.function.name, args),
        });
      }

      response = await this.client.chat.completions.create({
        model: this.model,
        max_tokens: 8192,
        messages: msgs,
        tools: openaiTools(),
      });
      msg = response.choices[0].message;
    }

    return parseGameResponse(msg.content || "");
  }
}

// ── Factory ─────────────────────────────────────────────────────

export function createProvider(): AIProvider {
  const p = process.env.AI_PROVIDER || "claude";
  console.log(`AI provider: ${p}`);
  if (p === "claude") return new ClaudeProvider();
  return new OpenAICompatibleProvider();
}