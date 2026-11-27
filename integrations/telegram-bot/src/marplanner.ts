/** Marplanner HTTP API client. The bot is a provisioned device like any tablet: it presents the
 * bootstrap key once to `POST /api/auth/provision`, keeps the device cookie, and uses the same
 * endpoints as the quick-changes page (docs/features/quick-changes.md). */

export type Slot = "breakfast" | "lunch" | "snack" | "dinner";
export const SLOTS: readonly Slot[] = ["breakfast", "lunch", "snack", "dinner"];

export interface Member {
  id: string;
  displayName: string;
  lifecycle: "active" | "archived";
}

export interface MenuItem {
  entryId: string;
  slot: Slot;
  label: string;
  source: "recurring" | "oneoff";
}

export interface FeedItem {
  id: string;
  occurrenceStart: string;
  title: string;
  decoratedTitle?: string | null;
  allDay: boolean;
  assignedTo: string[];
}

export interface DailyMessage {
  memberId: string;
  date: string;
  text: string;
}

export interface Household {
  timezone: string;
  language: "es" | "en";
}

export type EventInput =
  | { title: string; allDay: false; startUtc: string; endUtc: string; tzid: string }
  | { title: string; allDay: true; startDate: string; endDate: string };

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type Preview =
  { kind: "png"; png: Blob } | { kind: "rendering" } | { kind: "missing" } | { kind: "no-raster" };

export type PrintRequest =
  | { kind: "queued"; jobId: string }
  | { kind: "missing" }
  | { kind: "no-raster" }
  | { kind: "inactive" };

export interface PrintJob {
  id: string;
  derivedState:
    "pending" | "claimed" | "printed" | "failed" | "cancelled" | "dead-letter" | "retrying";
  failureReason?: string | null;
}

export interface MarplannerOptions {
  baseUrl: string;
  bootstrapKey: string;
  loadCookie(): string | null;
  saveCookie(cookie: string): void;
  fetch?: typeof fetch;
}

export interface Marplanner {
  household(): Promise<Household>;
  activeMembers(): Promise<Member[]>;
  pluginActive(id: "meals-recipes" | "daily-messages"): Promise<boolean>;
  menu(date: string): Promise<MenuItem[]>;
  skippedMenu(date: string): Promise<MenuItem[]>;
  events(fromUtc: string, toUtc: string): Promise<FeedItem[]>;
  note(memberId: string, date: string): Promise<DailyMessage | null>;
  createMeal(input: { date: string; slot: Slot; note: string }): Promise<string>;
  deleteMeal(entryId: string): Promise<boolean>;
  skipPlanned(entryId: string, date: string): Promise<void>;
  restorePlanned(entryId: string, date: string): Promise<void>;
  createEvent(input: EventInput): Promise<string>;
  assignEvent(eventId: string, memberIds: string[]): Promise<void>;
  deleteEvent(eventId: string): Promise<boolean>;
  putNote(input: { memberId: string; date: string; text: string }): Promise<void>;
  deleteNote(memberId: string, date: string): Promise<void>;
  /** Active members with the daily briefing switched on. */
  briefingMembers(): Promise<Member[]>;
  /** Generate one member's briefing; `paused` when their schedule skips that day. */
  generateBriefing(memberId: string, date: string): Promise<"generated" | "paused">;
  generateAllBriefings(date: string): Promise<"generated" | "busy">;
  briefingPreview(memberId: string, date: string): Promise<Preview>;
  printBriefing(memberId: string, date: string): Promise<PrintRequest>;
  printJob(jobId: string): Promise<PrintJob | null>;
}

export const DEVICE_LABEL = "Telegram bot";

/** `name=value` pairs from Set-Cookie headers, ready for a Cookie header. */
export function cookieHeader(setCookies: readonly string[]): string | null {
  const pairs = setCookies
    .map((line) => line.split(";")[0]?.trim() ?? "")
    .filter((pair) => pair.includes("=") && !pair.endsWith("="));
  return pairs.length ? pairs.join("; ") : null;
}

/** Whether the device key itself was refused: 401 for an unknown key, 403 `credential_invalid`
 * for a revoked or expired one. A 403 `scope_denied` is a permission answer, not a reason to
 * provision again. */
export async function credentialRejected(response: Response): Promise<boolean> {
  if (response.status === 401) return true;
  if (response.status !== 403) return false;
  try {
    const body = (await response.clone().json()) as { code?: unknown };
    return body.code === "credential_invalid";
  } catch {
    return false;
  }
}

export function createMarplanner(options: MarplannerOptions): Marplanner {
  const doFetch = options.fetch ?? fetch;
  // One failed provisioning stops further attempts until a restart: the server answers
  // repeated bootstrap failures with a backoff, and a wrong key needs a config change anyway.
  let provisioningFailed = false;

  async function provision(): Promise<string> {
    if (provisioningFailed) throw new ApiError(401, "provisioning failed earlier");
    const response = await doFetch(`${options.baseUrl}/api/auth/provision`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${options.bootstrapKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ label: DEVICE_LABEL }),
    });
    const cookie = response.ok ? cookieHeader(response.headers.getSetCookie()) : null;
    if (!cookie) {
      provisioningFailed = true;
      throw new ApiError(response.status, "provisioning refused");
    }
    options.saveCookie(cookie);
    return cookie;
  }

  // Requests that start together (a message reads settings, members and plugins at once) share
  // one provisioning instead of each minting its own device key.
  let inFlight: Promise<string> | null = null;
  function provisionOnce(): Promise<string> {
    inFlight ??= provision().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  /** A cookie to retry with after `rejected` got a 401: a newer stored one if another request
   * already provisioned again, otherwise a fresh provisioning. */
  function replacementFor(rejected: string): Promise<string> {
    const stored = options.loadCookie();
    return stored && stored !== rejected ? Promise.resolve(stored) : provisionOnce();
  }

  async function request(method: string, path: string, body?: unknown): Promise<Response> {
    const send = (cookie: string) =>
      doFetch(`${options.baseUrl}${path}`, {
        method,
        headers: {
          Cookie: cookie,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const cookie = options.loadCookie() ?? (await provisionOnce());
    let response = await send(cookie);
    if (await credentialRejected(response)) {
      response = await send(await replacementFor(cookie));
    }
    return response;
  }

  async function json<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await request(method, path, body);
    if (!response.ok) throw new ApiError(response.status, `${method} ${path}`);
    return (await response.json()) as T;
  }

  async function ok(method: string, path: string, body?: unknown): Promise<void> {
    const response = await request(method, path, body);
    if (!response.ok) throw new ApiError(response.status, `${method} ${path}`);
  }

  /** Delete that reports `false` when the target is already gone. */
  async function remove(path: string): Promise<boolean> {
    const response = await request("DELETE", path);
    if (response.status === 404) return false;
    if (!response.ok) throw new ApiError(response.status, `DELETE ${path}`);
    return true;
  }

  const q = (params: Record<string, string>) => new URLSearchParams(params).toString();

  return {
    async household() {
      const settings = await json<{ locale: Household }>("GET", "/api/settings");
      return {
        timezone: settings.locale.timezone,
        language: settings.locale.language === "en" ? "en" : "es",
      };
    },
    async activeMembers() {
      const members = await json<Member[]>("GET", "/api/members");
      return members.filter((member) => member.lifecycle === "active");
    },
    async pluginActive(id) {
      const catalog = await json<{ plugins: { id: string; state: string }[] }>(
        "GET",
        "/api/plugins"
      );
      return catalog.plugins.some((plugin) => plugin.id === id && plugin.state === "active");
    },
    menu: (date) => json("GET", `/api/menu?${q({ date })}`),
    skippedMenu: (date) => json("GET", `/api/menu/skipped?${q({ date })}`),
    events: (fromUtc, toUtc) =>
      json("GET", `/api/calendar/events?${q({ source: "all", from: fromUtc, to: toUtc })}`),
    async note(memberId, date) {
      const notes = await json<DailyMessage[]>(
        "GET",
        `/api/daily-messages?${q({ memberId, from: date, days: "1" })}`
      );
      return notes.find((note) => note.date === date) ?? null;
    },
    async createMeal(input) {
      const entry = await json<{ id: string }>("POST", "/api/meal-entries", {
        kind: "oneoff",
        ...input,
      });
      return entry.id;
    },
    deleteMeal: (entryId) => remove(`/api/meal-entries/${encodeURIComponent(entryId)}`),
    skipPlanned: (entryId, date) =>
      ok("PUT", `/api/meal-entries/${encodeURIComponent(entryId)}/skips/${date}`),
    async restorePlanned(entryId, date) {
      await remove(`/api/meal-entries/${encodeURIComponent(entryId)}/skips/${date}`);
    },
    async createEvent(input) {
      const created = await json<{ id: string }>("POST", "/api/calendar/events", input);
      return created.id;
    },
    assignEvent: (eventId, memberIds) =>
      ok("PUT", `/api/calendar/events/${encodeURIComponent(eventId)}/assignments`, { memberIds }),
    deleteEvent: (eventId) => remove(`/api/calendar/events/${encodeURIComponent(eventId)}`),
    putNote: (input) => ok("PUT", "/api/daily-messages", input),
    deleteNote: (memberId, date) => ok("DELETE", `/api/daily-messages?${q({ memberId, date })}`),
    async briefingMembers() {
      const [members, optIns] = await Promise.all([
        json<Member[]>("GET", "/api/members"),
        json<{ memberId: string; enabled: boolean }[]>("GET", "/api/daily-briefing/opt-in"),
      ]);
      const enabled = new Set(optIns.filter((row) => row.enabled).map((row) => row.memberId));
      return members.filter((member) => member.lifecycle === "active" && enabled.has(member.id));
    },
    async generateBriefing(memberId, date) {
      const result = await json<{ skipped?: boolean }>("POST", "/api/daily-briefing/generate", {
        memberId,
        date,
      });
      return result.skipped ? "paused" : "generated";
    },
    async generateAllBriefings(date) {
      const result = await json<{ status: string }>("POST", "/api/daily-briefing/generate-all", {
        date,
      });
      return result.status === "already_running" ? "busy" : "generated";
    },
    async briefingPreview(memberId, date) {
      const path = `/api/daily-briefing/${encodeURIComponent(memberId)}/${date}/preview.png`;
      const response = await request("GET", path);
      if (response.status === 200) return { kind: "png", png: await response.blob() };
      if (response.status === 202) return { kind: "rendering" };
      if (response.status === 404) return { kind: "missing" };
      if (response.status === 409) return { kind: "no-raster" };
      throw new ApiError(response.status, `GET ${path}`);
    },
    async printBriefing(memberId, date) {
      const path = `/api/daily-briefing/${encodeURIComponent(memberId)}/${date}/print`;
      const response = await request("POST", path);
      if (response.ok) {
        const body = (await response.json()) as { jobId: string };
        return { kind: "queued", jobId: body.jobId };
      }
      if (response.status === 404) return { kind: "missing" };
      if (response.status === 409) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        return body.error === "printable_raster_missing"
          ? { kind: "no-raster" }
          : { kind: "inactive" };
      }
      throw new ApiError(response.status, `POST ${path}`);
    },
    async printJob(jobId) {
      const response = await request("GET", "/api/printing/jobs");
      if (response.status === 503) return null;
      if (!response.ok) throw new ApiError(response.status, "GET /api/printing/jobs");
      const body = (await response.json()) as { jobs: PrintJob[] };
      return body.jobs.find((job) => job.id === jobId) ?? null;
    },
  };
}
