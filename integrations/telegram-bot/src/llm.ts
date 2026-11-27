/** OpenAI-compatible model calls (Groq by default): turn a message into tool calls, and
 * transcribe a voice note. The model only ever sees what the parent wrote, the calendar of the
 * next two weeks, the active members' names and the meal slots (FR-005). */

import type { ModelEndpoint } from "./config.ts";
import { addDays, type Language, weekdayName } from "./dates.ts";
import { SLOTS } from "./marplanner.ts";

/** The init argument of fetch (the DOM `RequestInit` name is not a lint global here). */
export type FetchInit = NonNullable<Parameters<typeof fetch>[1]>;

export class ModelError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface ToolCall {
  name: string;
  args: Record<string, unknown>;
}

export type Interpretation =
  { kind: "actions"; calls: ToolCall[] } | { kind: "reply"; text: string };

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface InterpretContext {
  today: string;
  language: Language;
  members: readonly string[];
}

/** The actions the model can plan. Each becomes one `ToolCall` named after its `type`. */
export const ACTIONS = [
  "add_meal",
  "add_appointment",
  "set_note",
  "show_day",
  "show_briefings",
  "undo",
] as const;

/** One tool that takes a list of actions. Models such as gpt-oss on Groq return a single tool
 * call per reply even when asked for parallel calls, so several changes in one message travel as
 * one list. */
export const TOOLS = [
  {
    type: "function",
    function: {
      name: "plan",
      description:
        "Record everything the message asks for, in order. Fields per type: add_meal (date, slot, text, mode), add_appointment (date, time, title, members), set_note (date, member, text), show_day (date), show_briefings (date), undo (none).",
      parameters: {
        type: "object",
        properties: {
          actions: {
            type: "array",
            items: {
              type: "object",
              properties: {
                type: {
                  type: "string",
                  enum: ACTIONS,
                  description:
                    "add_meal: a meal on one day's menu (one-off). add_appointment: an event on the family calendar. set_note: a short note on one member's printed briefing. show_day: what a day holds (agenda, menu, notes). show_briefings: the printed daily briefings (resúmenes), to view, regenerate or print them. undo: undo the user's last change.",
                },
                date: { type: "string", description: "Household date, YYYY-MM-DD" },
                slot: { type: "string", enum: SLOTS },
                text: { type: "string", description: "Meal or note text, in the user's words" },
                mode: {
                  type: "string",
                  enum: ["instead", "also"],
                  description:
                    "Meals only. instead (default) replaces the planned meal in that slot; also only when the user says as well / además / también",
                },
                time: {
                  type: "string",
                  description: "Appointment start HH:MM (24h); omit for all day",
                },
                title: { type: "string", description: "Appointment title, in the user's words" },
                members: {
                  type: "array",
                  items: { type: "string" },
                  description: "Appointment: names of the members it is for, as listed",
                },
                member: { type: "string", description: "Note: the member's name, as listed" },
              },
              required: ["type"],
            },
          },
        },
        required: ["actions"],
      },
    },
  },
] as const;

export function systemPrompt(context: InterpretContext): string {
  const days = Array.from({ length: 15 }, (_, index) => {
    const date = addDays(context.today, index);
    const tag = index === 0 ? " (today)" : index === 1 ? " (tomorrow)" : "";
    return `- ${date}: ${weekdayName(date, "en")}${tag}`;
  }).join("\n");
  const language = context.language === "es" ? "Spanish" : "English";
  return `You turn short messages from a parent into changes in the family planner, by calling tools.

Calendar (household time):
${days}

Members: ${context.members.join(", ")}.
Meal slots: breakfast, lunch (in Spain "comida"), snack ("merienda"), dinner ("cena").

Rules:
- Call the plan tool once, listing every action the message asks for, in order. A message may hold several changes: list them all (two meals, a meal and an appointment, ...).
- No date mentioned: use tomorrow, except for show_briefings, which defaults to today. A weekday name means its next date in the list, today included only if the user says today.
- Never invent missing details. If a required detail is missing or unclear (which member, which slot), do not call any tool: ask one short question instead.
- Keep the user's own words for meal texts, titles and notes; fix only obvious dictation errors.
- Questions and any text you write must be in ${language}, short, without markdown.`;
}

/** Longest wait a rate-limited request accepts before its single retry. The free tier's
 * per-minute limit is shared with other apps on the same account. */
export const MAX_RETRY_WAIT_S = 10;

async function post(
  endpoint: ModelEndpoint,
  path: string,
  init: FetchInit,
  doFetch: typeof fetch,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms))
) {
  for (let attempt = 0; ; attempt++) {
    let response: Response;
    try {
      response = await doFetch(`${endpoint.baseUrl}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${endpoint.apiKey}`, ...init.headers },
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw new ModelError(0, `request failed: ${(error as Error).name}`);
    }
    if (response.ok) return response;
    const retryAfter = Number(response.headers.get("retry-after"));
    if (
      response.status === 429 &&
      attempt === 0 &&
      Number.isFinite(retryAfter) &&
      retryAfter > 0 &&
      retryAfter <= MAX_RETRY_WAIT_S
    ) {
      await wait(retryAfter * 1000);
      continue;
    }
    throw new ModelError(response.status, `${path}: ${response.status}`);
  }
}

interface ChatResponse {
  choices?: {
    message?: {
      content?: string | null;
      tool_calls?: { function?: { name?: string; arguments?: string } }[];
    };
  }[];
}

export function parseChatResponse(body: ChatResponse): Interpretation {
  const message = body.choices?.[0]?.message;
  const calls: ToolCall[] = [];
  for (const call of message?.tool_calls ?? []) {
    const name = call.function?.name;
    if (!name) continue;
    let args: unknown;
    try {
      args = call.function?.arguments ? JSON.parse(call.function.arguments) : {};
    } catch {
      throw new ModelError(200, "tool arguments are not JSON");
    }
    const record = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
    if (name !== "plan") {
      calls.push({ name, args: record });
      continue;
    }
    for (const action of Array.isArray(record.actions) ? record.actions : []) {
      if (!action || typeof action !== "object") continue;
      const { type, ...rest } = action as Record<string, unknown>;
      calls.push({ name: typeof type === "string" ? type : "", args: rest });
    }
  }
  const text = message?.content?.trim();
  if (calls.length || (message?.tool_calls?.length && !text)) return { kind: "actions", calls };
  if (!text) throw new ModelError(200, "empty model reply");
  return { kind: "reply", text };
}

export async function interpret(
  endpoint: ModelEndpoint,
  context: InterpretContext,
  turns: readonly ChatTurn[],
  doFetch: typeof fetch = fetch,
  wait?: (ms: number) => Promise<void>
): Promise<Interpretation> {
  const response = await post(
    endpoint,
    "/chat/completions",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: endpoint.model,
        temperature: 0,
        tool_choice: "auto",
        tools: TOOLS,
        messages: [{ role: "system", content: systemPrompt(context) }, ...turns],
      }),
    },
    doFetch,
    wait
  );
  return parseChatResponse((await response.json()) as ChatResponse);
}

export async function transcribe(
  endpoint: ModelEndpoint,
  audio: Blob,
  language: Language,
  doFetch: typeof fetch = fetch
): Promise<string> {
  const form = new FormData();
  form.append("file", audio, "voice.ogg");
  form.append("model", endpoint.model);
  form.append("language", language);
  form.append("response_format", "json");
  const response = await post(
    endpoint,
    "/audio/transcriptions",
    { method: "POST", body: form },
    doFetch
  );
  const body = (await response.json()) as { text?: string };
  const text = body.text?.trim();
  if (!text) throw new ModelError(200, "empty transcription");
  return text;
}
