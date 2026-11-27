/** Environment configuration. Secrets come from `infra/docker/.env.local`, never the repository. */

export interface ModelEndpoint {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface Config {
  telegramToken: string;
  allowedUsers: ReadonlySet<number>;
  marplannerUrl: string;
  bootstrapKey: string;
  llm: ModelEndpoint;
  stt: ModelEndpoint;
  stateDir: string;
  /** Household time (HH:MM) of the morning summary; null when it is off. */
  morningTime: string | null;
  /** IPP address of the A4 printer, e.g. ipp://192.168.1.196:631/ipp/print; null when none. */
  printerUrl: string | null;
}

const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
const DEFAULT_LLM_MODEL = "openai/gpt-oss-120b";
const DEFAULT_STT_MODEL = "whisper-large-v3-turbo";

type Env = Record<string, string | undefined>;

export class ConfigError extends Error {}

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new ConfigError(`${name} is required`);
  return value;
}

export function parseAllowedUsers(value: string): Set<number> {
  const ids = new Set<number>();
  for (const part of value.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (!/^\d+$/.test(trimmed)) {
      throw new ConfigError(`TELEGRAM_ALLOWED_USERS: "${trimmed}" is not a Telegram user id`);
    }
    ids.add(Number(trimmed));
  }
  if (ids.size === 0) throw new ConfigError("TELEGRAM_ALLOWED_USERS lists no user");
  return ids;
}

export function parseMorningTime(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(trimmed)) {
    throw new ConfigError(`MORNING_SUMMARY_TIME: "${trimmed}" is not a HH:MM time`);
  }
  return trimmed;
}

export function parsePrinterUrl(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (!/^ipps?:\/\/[^/\s]+\/\S*$/.test(trimmed)) {
    throw new ConfigError(`PRINTER_URL: "${trimmed}" is not an ipp:// address`);
  }
  return trimmed;
}

export function loadConfig(env: Env = process.env): Config {
  const llm: ModelEndpoint = {
    baseUrl: (env.LLM_BASE_URL?.trim() || GROQ_BASE_URL).replace(/\/+$/, ""),
    apiKey: required(env, "LLM_API_KEY"),
    model: env.LLM_MODEL?.trim() || DEFAULT_LLM_MODEL,
  };
  return {
    telegramToken: required(env, "TELEGRAM_BOT_TOKEN"),
    allowedUsers: parseAllowedUsers(required(env, "TELEGRAM_ALLOWED_USERS")),
    marplannerUrl: (env.MARPLANNER_URL?.trim() || "http://marplanner:3000").replace(/\/+$/, ""),
    bootstrapKey: required(env, "MP_BOOTSTRAP_KEY"),
    llm,
    stt: {
      baseUrl: (env.STT_BASE_URL?.trim() || llm.baseUrl).replace(/\/+$/, ""),
      apiKey: env.STT_API_KEY?.trim() || llm.apiKey,
      model: env.STT_MODEL?.trim() || DEFAULT_STT_MODEL,
    },
    stateDir: env.STATE_DIR?.trim() || "/state",
    morningTime: parseMorningTime(env.MORNING_SUMMARY_TIME),
    printerUrl: parsePrinterUrl(env.PRINTER_URL),
  };
}
