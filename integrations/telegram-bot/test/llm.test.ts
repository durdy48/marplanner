import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type FetchInit,
  interpret,
  ModelError,
  parseChatResponse,
  systemPrompt,
  transcribe,
} from "../src/llm.ts";

const ENDPOINT = { baseUrl: "https://llm.example/v1", apiKey: "secret", model: "m" };

describe("model calls", () => {
  it("expands the plan tool's list into one call per action, in order", () => {
    const plan = {
      actions: [
        { type: "add_meal", date: "2026-11-30", slot: "snack", text: "bocadillo" },
        { type: "add_meal", date: "2026-11-30", slot: "snack", text: "fruta", mode: "also" },
        {
          type: "add_appointment",
          date: "2026-11-30",
          time: "09:00",
          title: "Reunión",
          members: ["Papá"],
        },
      ],
    };
    assert.deepEqual(
      parseChatResponse({
        choices: [
          {
            message: {
              tool_calls: [{ function: { name: "plan", arguments: JSON.stringify(plan) } }],
            },
          },
        ],
      }),
      {
        kind: "actions",
        calls: [
          { name: "add_meal", args: { date: "2026-11-30", slot: "snack", text: "bocadillo" } },
          {
            name: "add_meal",
            args: { date: "2026-11-30", slot: "snack", text: "fruta", mode: "also" },
          },
          {
            name: "add_appointment",
            args: { date: "2026-11-30", time: "09:00", title: "Reunión", members: ["Papá"] },
          },
        ],
      }
    );
  });

  it("treats an empty plan as no action, and a malformed one as a model error", () => {
    assert.deepEqual(
      parseChatResponse({
        choices: [
          {
            message: { tool_calls: [{ function: { name: "plan", arguments: '{"actions":[]}' } }] },
          },
        ],
      }),
      { kind: "actions", calls: [] }
    );
    assert.throws(
      () =>
        parseChatResponse({
          choices: [{ message: { tool_calls: [{ function: { name: "plan", arguments: "{" } }] } }],
        }),
      ModelError
    );
  });

  it("falls back to the text as a question when no tool is called", () => {
    assert.deepEqual(parseChatResponse({ choices: [{ message: { content: " ¿Para quién? " } }] }), {
      kind: "reply",
      text: "¿Para quién?",
    });
    assert.throws(() => parseChatResponse({ choices: [{ message: { content: "" } }] }), ModelError);
  });

  it("gives the model the next two weeks of dates, the member names and nothing else", () => {
    const prompt = systemPrompt({
      today: "2026-11-27",
      language: "es",
      members: ["Ana", "Leo"],
    });
    assert.match(prompt, /2026-11-27: Friday \(today\)/);
    assert.match(prompt, /2026-11-28: Saturday \(tomorrow\)/);
    assert.match(prompt, /2026-12-11/);
    assert.match(prompt, /Members: Ana, Leo\./);
    assert.match(prompt, /must be in Spanish/);
  });

  it("sends the conversation with the tools and the key, and maps HTTP failures", async () => {
    let body: Record<string, unknown> = {};
    let auth = "";
    const ok = (async (_url: string, init: FetchInit) => {
      body = JSON.parse(init.body as string);
      auth = (init.headers as Record<string, string>).Authorization;
      return Response.json({ choices: [{ message: { content: "¿Qué día?" } }] });
    }) as unknown as typeof fetch;
    const result = await interpret(
      ENDPOINT,
      { today: "2026-11-27", language: "es", members: [] },
      [{ role: "user", content: "cena pizza" }],
      ok
    );
    assert.deepEqual(result, { kind: "reply", text: "¿Qué día?" });
    assert.equal(auth, "Bearer secret");
    assert.equal(body.model, "m");
    assert.equal((body.messages as unknown[]).length, 2);
    assert.equal((body.tools as unknown[]).length, 1);

    const limited = (async () => new Response("{}", { status: 429 })) as unknown as typeof fetch;
    await assert.rejects(
      interpret(ENDPOINT, { today: "2026-11-27", language: "es", members: [] }, [], limited),
      (error: unknown) => error instanceof ModelError && error.status === 429
    );
  });

  it("uploads the voice note for transcription in the household language", async () => {
    let form: FormData | undefined;
    let url = "";
    const doFetch = (async (target: string, init: FetchInit) => {
      url = target;
      form = init.body as FormData;
      return Response.json({ text: " mañana cena pizza " });
    }) as unknown as typeof fetch;
    const text = await transcribe(ENDPOINT, new Blob(["ogg"]), "es", doFetch);
    assert.equal(text, "mañana cena pizza");
    assert.equal(url, "https://llm.example/v1/audio/transcriptions");
    assert.equal(form?.get("language"), "es");
    assert.equal(form?.get("model"), "m");
  });

  it("retries once after a short rate-limit wait, and gives up on a long one", async () => {
    let calls = 0;
    const waits: number[] = [];
    const flaky = (async () => {
      calls += 1;
      return calls === 1
        ? new Response("{}", { status: 429, headers: { "retry-after": "3" } })
        : Response.json({ choices: [{ message: { content: "¿Qué día?" } }] });
    }) as unknown as typeof fetch;
    const context = { today: "2026-11-27", language: "es" as const, members: [] };
    const fakeWait = async (ms: number) => void waits.push(ms);
    assert.deepEqual(await interpret(ENDPOINT, context, [], flaky, fakeWait), {
      kind: "reply",
      text: "¿Qué día?",
    });
    assert.deepEqual(waits, [3000]);

    const long = (async () =>
      new Response("{}", {
        status: 429,
        headers: { "retry-after": "40" },
      })) as unknown as typeof fetch;
    await assert.rejects(
      interpret(ENDPOINT, context, [], long, fakeWait),
      (error: unknown) => error instanceof ModelError && error.status === 429
    );
    assert.deepEqual(waits, [3000]);
  });
});
