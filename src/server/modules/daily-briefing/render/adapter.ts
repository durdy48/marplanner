// ─────────────────────────────────────────────────────────────────────
// Envelope -> pressedslip Slot adapter.
// PORTED from v1 `apps/api/src/lib/daily-briefing/minimum-adapter.ts`
// (v1-study, unwrap-or-throw discipline) — verbatim per block-type case;
// only the envelope's own field names changed (v1's `BriefingEnvelope`
// carries `.version`/`.blocks[].id`, dropped here — see RenderEnvelope,
// ./types.ts). Every case below is pure data-shape dispatch/validation
// for every catalogue block type (`src/shared/dailyBriefingBlocks.ts`).
//
// BOUNDARY (v1 spec §2 unwrap-or-throw, preserved verbatim):
// - Reads ONLY block.type/title/data — no defaults, no coalescing, no
// fallback. Throws AdapterError on any missing/null/wrong-shaped field.
// - pressedslip's dispatch key is `blockType` (NOT `type`); `block.id` is
// NOT carried into the Slot — pressedslip derives its own synthetic id
// from `${blockType}-${index}` internally.
// ─────────────────────────────────────────────────────────────────────
import type { BlockRegistryType } from "../../../../shared/dailyBriefingBlocks";
import { notoEmojiPngDataUri } from "./emoji-images";
import { REMINDER_EMOJI_PX, type RemindersData } from "./blocks/reminders";

export class AdapterError extends Error {
  constructor(blockType: string, field: string, reason: string) {
    super(`daily-briefing-adapter: block "${blockType}" field "${field}": ${reason}`);
    this.name = "AdapterError";
  }
}

function need<T>(blockType: string, field: string, v: T | undefined | null, kind: string): T {
  if (v === undefined || v === null) {
    throw new AdapterError(blockType, field, `missing (expected ${kind})`);
  }
  return v;
}

function needString(t: string, f: string, v: unknown): string {
  const got = need(t, f, v, "string");
  if (typeof got !== "string") throw new AdapterError(t, f, `expected string, got ${typeof got}`);
  return got;
}

function needNumber(t: string, f: string, v: unknown): number {
  const got = need(t, f, v, "number");
  if (typeof got !== "number") throw new AdapterError(t, f, `expected number, got ${typeof got}`);
  return got;
}

function needArray<T>(t: string, f: string, v: unknown, of: string): T[] {
  const got = need(t, f, v, `array<${of}>`);
  if (!Array.isArray(got)) throw new AdapterError(t, f, `expected array, got ${typeof got}`);
  return got as T[];
}

/** Image sources for an `images` reminder item: one vendored Noto SVG per emoji, in order. An
 * emoji the app no longer ships (removed from the catalog after the briefing was generated) is
 * skipped rather than failing the whole block; with none left the item prints its text. */
function reminderEmojiImages(
  emojis: string[],
  alt: string
): NonNullable<RemindersData["groups"][number]["items"][number]["images"]> {
  const images: NonNullable<RemindersData["groups"][number]["items"][number]["images"]> = [];
  for (const emoji of emojis) {
    const src = typeof emoji === "string" ? notoEmojiPngDataUri(emoji, REMINDER_EMOJI_PX) : null;
    if (src === null) {
      console.warn("daily-briefing.adapter.reminder-emoji-missing", { emoji: String(emoji) });
      continue;
    }
    images.push({ src, alt: alt || emoji });
  }
  return images;
}

const EMOJI_CODEPOINTS =
  /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u{FE0F}|\u{200D}|\u{20E3}/gu;

/** Free text typed by the household (a chore or meal name, a reminder, the day's message, an
 * agenda line) as the slip can print it. The receipt font has no emoji glyphs, so an emoji typed
 * into the text would print as an empty box; the stored snapshot keeps the text as written.
 * Text made only of emoji is left alone rather than printed blank. */
function printableText(text: string): string {
  const stripped = text.replace(EMOJI_CODEPOINTS, "").replace(/\s+/g, " ").trim();
  return stripped.length > 0 ? stripped : text;
}

/** The emoji of a text made only of emoji and spaces, one per grapheme (so a ZWJ sequence or a
 * flag stays whole), or null when the text holds anything else. */
function emojiOnlyGraphemes(text: string): string[] | null {
  if (text.trim().length === 0 || text.replace(EMOJI_CODEPOINTS, "").trim().length > 0) {
    return null;
  }
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return [...segmenter.segment(text)]
    .map(({ segment }) => segment)
    .filter((segment) => segment.trim().length > 0);
}

/** Characters that print as an empty box on the slip, each with the nearest one that does not.
 * Wikipedia's Spanish text writes its dashes with the horizontal bar. The font file has no entry
 * for the non-breaking hyphen either, but the renderer draws it with the hyphen's outline, so it
 * stays and keeps its word together.
 */
const RECEIPT_GLYPH_FALLBACKS: Readonly<Record<string, string>> = {
  "\u2015": "\u2014", // horizontal bar -> em dash
  "\u02BB": "'", // modifier letter turned comma (the Hawaiian okina)
};

/** An on-this-day line as the slip can print it; the stored snapshot keeps the source's text.
 * Runs of whitespace collapse to one space, except the no-break space, which the source puts
 * between a number and its unit ("28 km", "50 000") to keep them on one line.
 */
function printableLine(text: string): string {
  return text
    .replace(/[\u2015\u02BB]/g, (char) => RECEIPT_GLYPH_FALLBACKS[char])
    .replace(/[^\S\u00A0]+/g, " ")
    .trim();
}

/** Dispatch by block.type. Returns the data shape the corresponding pressedslip
 * block schema expects. Throws AdapterError on any envelope-shape violation.
 */
export function adaptBlockData(blockType: string, raw: unknown): unknown {
  const data = raw as Record<string, unknown>;
  if (typeof data !== "object" || data === null) {
    throw new AdapterError(blockType, "<root>", "expected object");
  }

  // Exhaustive over the catalogue: a block type without a case fails typecheck at `default`.
  const type = blockType as BlockRegistryType;
  switch (type) {
    case "quoteOfDay":
      return {
        text: needString(blockType, "text", data.text),
        author: needString(blockType, "author", data.author),
      };
    case "dadJoke":
      return { text: needString(blockType, "text", data.text) };
    case "englishWord":
      return {
        word: needString(blockType, "word", data.word),
        type: needString(blockType, "type", data.type),
        translation: needString(blockType, "translation", data.translation),
        example: needString(blockType, "example", data.example),
        exampleEs: needString(blockType, "exampleEs", data.exampleEs),
      };
    case "saintOfDay": {
      const out: Record<string, unknown> = {
        saints: needArray<string>(blockType, "saints", data.saints, "string").map((saint, i) =>
          needString(blockType, `saints[${i}]`, saint)
        ),
      };
      if (data.feast !== undefined) out.feast = needString(blockType, "feast", data.feast);
      return out;
    }
    case "wordOfDay": {
      const out: Record<string, unknown> = {
        word: needString(blockType, "word", data.word),
        type: needString(blockType, "type", data.type),
        definition: needString(blockType, "definition", data.definition),
      };
      if (data.example !== undefined && data.example !== null) {
        out.example = needString(blockType, "example", data.example);
      }
      if (data.pronunciation !== undefined) {
        out.pronunciation = needString(blockType, "pronunciation", data.pronunciation);
      }
      return out;
    }
    case "phonics":
      return {
        words: needArray<Record<string, unknown>>(blockType, "words", data.words, "object").map(
          (w, i) => {
            const field = `words[${i}]`;
            if (typeof w !== "object" || w === null) {
              throw new AdapterError(blockType, field, "expected object");
            }
            const word = needString(blockType, `${field}.word`, w.word);
            const graphemes = needArray<unknown>(
              blockType,
              `${field}.graphemes`,
              w.graphemes,
              "string"
            ).map((g, gi) => needString(blockType, `${field}.graphemes[${gi}]`, g));
            if (graphemes.join("") !== word) {
              throw new AdapterError(blockType, `${field}.graphemes`, `do not spell "${word}"`);
            }
            const tricky = need(blockType, `${field}.tricky`, w.tricky, "boolean");
            if (typeof tricky !== "boolean") {
              throw new AdapterError(blockType, `${field}.tricky`, "expected boolean");
            }
            return { word, graphemes, tricky };
          }
        ),
      };
    case "wouldYouRather":
      return {
        optionA: needString(blockType, "optionA", data.optionA),
        optionB: needString(blockType, "optionB", data.optionB),
      };
    case "riddle":
      return {
        question: needString(blockType, "question", data.question),
        answer: needString(blockType, "answer", data.answer),
      };
    case "animalFact":
      return {
        text: needString(blockType, "text", data.text),
        animal: needString(blockType, "animal", data.animal),
      };
    case "numberFact": {
      const kind = needString(blockType, "kind", data.kind);
      if (kind !== "math" && kind !== "trivia") {
        throw new AdapterError(blockType, "kind", `expected "math"|"trivia", got "${kind}"`);
      }
      return {
        number: needNumber(blockType, "number", data.number),
        fact: needString(blockType, "fact", data.fact),
        kind,
      };
    }
    case "trivia": {
      const diff = needString(blockType, "difficulty", data.difficulty);
      if (diff !== "easy" && diff !== "medium" && diff !== "hard") {
        throw new AdapterError(blockType, "difficulty", `expected easy|medium|hard, got "${diff}"`);
      }
      return {
        question: needString(blockType, "question", data.question),
        options: needArray<string>(blockType, "options", data.options, "string").map((o, i) => {
          if (typeof o !== "string")
            throw new AdapterError(blockType, `options[${i}]`, "expected string");
          return o;
        }),
        category: needString(blockType, "category", data.category),
        difficulty: diff,
      };
    }
    case "onThisDay": {
      const out: Record<string, unknown> = {};
      const lines = (field: string, value: unknown): string[] =>
        needArray<string>(blockType, field, value, "string").map(printableLine);
      if (data.events !== undefined) out.events = lines("events", data.events);
      if (data.births !== undefined) out.births = lines("births", data.births);
      if (data.deaths !== undefined) out.deaths = lines("deaths", data.deaths);
      return out;
    }
    case "drawingPrompt": {
      const req = data.requiresDrawingSpace;
      if (req !== true)
        throw new AdapterError(blockType, "requiresDrawingSpace", `expected literal true`);
      return {
        prompt: needString(blockType, "prompt", data.prompt),
        requiresDrawingSpace: true as const,
      };
    }
    case "birthday": {
      const family = needArray<{ name: unknown; daysUntil: unknown }>(
        blockType,
        "family",
        data.family,
        "object"
      ).map((m, i) => ({
        name: needString(blockType, `family[${i}].name`, m.name),
        daysUntil: needNumber(blockType, `family[${i}].daysUntil`, m.daysUntil),
      }));
      const out: Record<string, unknown> = { family };
      if (data.daysUntilOwn !== undefined) {
        out.daysUntilOwn = needNumber(blockType, "daysUntilOwn", data.daysUntilOwn);
      }
      if (data.ownLabel !== undefined) {
        out.ownLabel = needString(blockType, "ownLabel", data.ownLabel);
      }
      return out;
    }
    case "today": {
      const strings = (field: "bullets" | "household"): string[] =>
        needArray<string>(blockType, field, data[field], "string").map((b, i) => {
          if (typeof b !== "string")
            throw new AdapterError(blockType, `${field}[${i}]`, "expected string");
          return printableText(b);
        });
      // Snapshots generated before the household list existed carry `bullets` only.
      return data.household === undefined
        ? { bullets: strings("bullets") }
        : { bullets: strings("bullets"), household: strings("household") };
    }
    case "message":
      return { text: needString(blockType, "text", data.text) };
    case "reminders": {
      const groups = needArray<Record<string, unknown>>(blockType, "groups", data.groups, "object");
      return {
        groups: groups.map((g, gi) => {
          const items = needArray<Record<string, unknown>>(
            blockType,
            `groups[${gi}].items`,
            g.items,
            "object"
          );
          const out: {
            separator?: string;
            title?: string;
            items: RemindersData["groups"][number]["items"];
          } = {
            items: items.map((it, ii) => {
              const value = needString(blockType, `groups[${gi}].items[${ii}].value`, it.value);
              const item: RemindersData["groups"][number]["items"][number] = {
                value: printableText(value),
              };
              if (it.id !== undefined) {
                item.id = needString(blockType, `groups[${gi}].items[${ii}].id`, it.id);
              }
              if (it.emojis !== undefined) {
                const images = reminderEmojiImages(
                  needArray<string>(
                    blockType,
                    `groups[${gi}].items[${ii}].emojis`,
                    it.emojis,
                    "string"
                  ),
                  item.value
                );
                if (images.length > 0) item.images = images;
              } else {
                // A text reminder typed as emoji only prints the Noto artwork, like an `images`
                // reminder, when the app ships it; otherwise the text stays as written.
                const typed = emojiOnlyGraphemes(value);
                const images = typed ? reminderEmojiImages(typed, value) : [];
                if (typed && images.length === typed.length) item.images = images;
              }
              return item;
            }),
          };
          if (g.separator !== undefined) {
            out.separator = needString(blockType, `groups[${gi}].separator`, g.separator);
          }
          if (g.title !== undefined) {
            out.title = needString(blockType, `groups[${gi}].title`, g.title);
          }
          return out;
        }),
      };
    }
    case "meals": {
      const out: Record<string, unknown> = {};
      for (const slot of ["lunch", "snack", "dinner"] as const) {
        if (data[slot] === undefined) continue;
        // Existing snapshots retain scalar slots; new generation stores structured lists.
        if (typeof data[slot] === "string") {
          out[slot] = printableText(needString(blockType, slot, data[slot]));
          continue;
        }
        out[slot] = needArray<Record<string, unknown>>(blockType, slot, data[slot], "meal").map(
          (item, i) => {
            const field = `${slot}[${i}]`;
            if (typeof item !== "object" || item === null || Array.isArray(item)) {
              throw new AdapterError(blockType, field, "expected meal object");
            }
            const kind = needString(blockType, `${field}.kind`, item.kind);
            if (kind !== "recipe" && kind !== "note") {
              throw new AdapterError(blockType, `${field}.kind`, "expected recipe|note");
            }
            return {
              kind,
              label: printableText(needString(blockType, `${field}.label`, item.label)),
            };
          }
        );
      }
      return out;
    }
    case "choreList": {
      const periods = needArray<Record<string, unknown>>(
        blockType,
        "periods",
        data.periods,
        "period"
      ).map((period, pi) => {
        const field = `periods[${pi}]`;
        if (typeof period !== "object" || period === null || Array.isArray(period)) {
          throw new AdapterError(blockType, field, "expected period object");
        }
        return {
          id: needString(blockType, `${field}.id`, period.id),
          chores: needArray<Record<string, unknown>>(
            blockType,
            `${field}.chores`,
            period.chores,
            "chore"
          ).map((chore, ci) => {
            const choreField = `${field}.chores[${ci}]`;
            if (typeof chore !== "object" || chore === null || Array.isArray(chore)) {
              throw new AdapterError(blockType, choreField, "expected chore object");
            }
            if (typeof chore.completed !== "boolean") {
              throw new AdapterError(blockType, `${choreField}.completed`, "expected boolean");
            }
            return {
              name: printableText(needString(blockType, `${choreField}.name`, chore.name)),
              completed: chore.completed,
            };
          }),
        };
      });
      return { periods };
    }
    case "streak":
    case "streakText": {
      const last7 = needArray<boolean>(blockType, "last7", data.last7, "boolean").map((b, i) => {
        if (typeof b !== "boolean")
          throw new AdapterError(blockType, `last7[${i}]`, "expected boolean");
        return b;
      });
      return {
        days: needNumber(blockType, "days", data.days),
        label: needString(blockType, "label", data.label),
        last7,
      };
    }
    case "weather":
    case "weatherText": {
      // Aligned to the REAL generator shape (`../blocks/weather.ts#WeatherBlockData`, i.e.
      // `ForecastDay` from `src/shared/weather.ts`) — the generator is canon, this adapter
      // adapts (the previous v1-shaped case here never matched what
      // `generateWeatherBlock`/`generateWeatherTextBlock` actually emit, so every real weather
      // payload threw `AdapterError` and both blocks landed in `failedRenderBlocks` on every
      // print for weather-configured households). `date` IS validated and returned below (it's
      // part of `ForecastDay`) — the render-defs' own zod schemas just don't declare a `date`
      // field, so pressedslip's schema parse silently strips it before `render` ever sees it;
      // this adapter has no reason to omit a field its downstream consumer doesn't need.
      const conditionKey = needString(blockType, "conditionKey", data.conditionKey);
      const allowed = [
        "clear",
        "mostlyClear",
        "partlyCloudy",
        "overcast",
        "fog",
        "drizzle",
        "freezingDrizzle",
        "rain",
        "freezingRain",
        "snow",
        "snowGrains",
        "rainShowers",
        "snowShowers",
        "thunderstorm",
        "thunderstormHail",
        "unknown",
      ] as const;
      if (!(allowed as readonly string[]).includes(conditionKey)) {
        throw new AdapterError(blockType, "conditionKey", `unknown conditionKey "${conditionKey}"`);
      }
      return {
        date: needString(blockType, "date", data.date),
        conditionKey,
        tempMinC: needNumber(blockType, "tempMinC", data.tempMinC),
        tempMaxC: needNumber(blockType, "tempMaxC", data.tempMaxC),
        rainPct: needNumber(blockType, "rainPct", data.rainPct),
      };
    }
    case "shotgun":
      return {
        ranking: needArray<string>(blockType, "ranking", data.ranking, "string").map((n, i) => {
          if (typeof n !== "string")
            throw new AdapterError(blockType, `ranking[${i}]`, "expected string");
          return n;
        }),
      };
    case "wordSearch": {
      const difficulty = needString(blockType, "difficulty", data.difficulty);
      if (difficulty !== "easy" && difficulty !== "medium" && difficulty !== "hard") {
        throw new AdapterError(
          blockType,
          "difficulty",
          `expected easy|medium|hard, got "${difficulty}"`
        );
      }
      const cols = needNumber(blockType, "cols", data.cols);
      if (!Number.isInteger(cols) || cols <= 0) {
        throw new AdapterError(blockType, "cols", `expected positive integer, got ${cols}`);
      }
      const rows = needNumber(blockType, "rows", data.rows);
      if (!Number.isInteger(rows) || rows <= 0) {
        throw new AdapterError(blockType, "rows", `expected positive integer, got ${rows}`);
      }
      const grid = needArray<unknown[]>(blockType, "grid", data.grid, "array<string>");
      if (grid.length !== rows) {
        throw new AdapterError(blockType, "grid", `expected ${rows} rows, got ${grid.length}`);
      }
      return {
        grid: grid.map((row, i) => {
          const cells = needArray<string>(blockType, `grid[${i}]`, row, "string");
          if (cells.length !== cols) {
            throw new AdapterError(
              blockType,
              `grid[${i}]`,
              `expected ${cols} cells, got ${cells.length}`
            );
          }
          return cells.map((letter, j) => {
            if (typeof letter !== "string")
              throw new AdapterError(blockType, `grid[${i}][${j}]`, "expected string");
            if (letter.length !== 1) {
              throw new AdapterError(
                blockType,
                `grid[${i}][${j}]`,
                `expected length 1, got ${letter.length}`
              );
            }
            return letter;
          });
        }),
        words: needArray<string>(blockType, "words", data.words, "string").map((word, i) => {
          if (typeof word !== "string")
            throw new AdapterError(blockType, `words[${i}]`, "expected string");
          if (word.length === 0)
            throw new AdapterError(blockType, `words[${i}]`, "expected non-empty string");
          return word;
        }),
      };
    }
    default: {
      // Unknown strings from stored envelopes still land here at runtime.
      const unhandled: never = type;
      throw new AdapterError(String(unhandled), "<type>", "unknown block type");
    }
  }
}
