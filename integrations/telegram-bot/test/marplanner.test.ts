import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { FetchInit } from "../src/llm.ts";
import {
  ApiError,
  cookieHeader,
  createMarplanner,
  credentialRejected,
  DEVICE_LABEL,
} from "../src/marplanner.ts";

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

/** A fetch that records requests and answers from a script of handlers. */
function scripted(handler: (seen: Seen) => Response) {
  const seen: Seen[] = [];
  const doFetch = (async (url: string | URL, init?: FetchInit) => {
    const request: Seen = {
      url: String(url),
      method: init?.method ?? "GET",
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body as string | undefined,
    };
    seen.push(request);
    return handler(request);
  }) as typeof fetch;
  return { seen, doFetch };
}

function provisioned(cookie = "mp_device_key=mpd-new"): Response {
  const headers = new Headers();
  headers.append("Set-Cookie", `${cookie}; HttpOnly; Secure; SameSite=Lax; Path=/`);
  headers.append("Set-Cookie", "mp_provisioned=1; Secure; SameSite=Lax; Path=/");
  return new Response(JSON.stringify({ provisioned: true }), { status: 201, headers });
}

describe("Marplanner client", () => {
  it("keeps only name=value pairs from Set-Cookie headers", () => {
    assert.equal(cookieHeader(["a=1; Path=/", "b=2; Secure"]), "a=1; b=2");
    assert.equal(cookieHeader(["a=; Max-Age=0"]), null);
  });

  it("provisions a labelled device with the bootstrap key on first use and stores the cookie", async () => {
    let stored: string | null = null;
    const { seen, doFetch } = scripted((request) =>
      request.url.endsWith("/api/auth/provision")
        ? provisioned()
        : Response.json([
            { id: "m1", displayName: "Ana", lifecycle: "active" },
            { id: "m2", displayName: "Old", lifecycle: "archived" },
          ])
    );
    const api = createMarplanner({
      baseUrl: "http://marplanner:3000",
      bootstrapKey: "mpk-boot",
      loadCookie: () => stored,
      saveCookie: (cookie) => (stored = cookie),
      fetch: doFetch,
    });
    const members = await api.activeMembers();
    assert.deepEqual(
      members.map((member) => member.id),
      ["m1"]
    );
    assert.equal(seen[0].headers.Authorization, "Bearer mpk-boot");
    assert.deepEqual(JSON.parse(seen[0].body ?? "{}"), { label: DEVICE_LABEL });
    assert.equal(stored, "mp_device_key=mpd-new; mp_provisioned=1");
    assert.equal(seen[1].headers.Cookie, stored);
    assert.equal(seen[1].headers.Authorization, undefined);
  });

  it("provisions again once after a 401, then retries the request", async () => {
    let stored: string | null = "mp_device_key=mpd-revoked";
    let calls = 0;
    const { seen, doFetch } = scripted((request) => {
      if (request.url.endsWith("/api/auth/provision")) return provisioned();
      calls += 1;
      return calls === 1
        ? new Response(null, { status: 401 })
        : Response.json({ locale: { timezone: "Europe/Madrid", language: "es" } });
    });
    const api = createMarplanner({
      baseUrl: "http://m",
      bootstrapKey: "k",
      loadCookie: () => stored,
      saveCookie: (cookie) => (stored = cookie),
      fetch: doFetch,
    });
    assert.deepEqual(await api.household(), { timezone: "Europe/Madrid", language: "es" });
    assert.deepEqual(
      seen.map((request) => request.url.replace("http://m", "")),
      ["/api/settings", "/api/auth/provision", "/api/settings"]
    );
  });

  it("stops provisioning after one refusal instead of looping into the backoff", async () => {
    const { seen, doFetch } = scripted(() => new Response(null, { status: 401 }));
    const api = createMarplanner({
      baseUrl: "http://m",
      bootstrapKey: "wrong",
      loadCookie: () => null,
      saveCookie: () => undefined,
      fetch: doFetch,
    });
    await assert.rejects(api.household(), ApiError);
    await assert.rejects(api.household(), ApiError);
    assert.equal(seen.length, 1);
  });

  it("uses the quick-changes endpoints and reports a missing target as false", async () => {
    const { seen, doFetch } = scripted((request) => {
      if (request.method === "POST" && request.url.endsWith("/api/meal-entries"))
        return Response.json({ id: "e1" }, { status: 201 });
      if (request.method === "DELETE" && request.url.includes("/api/calendar/events/"))
        return new Response(null, { status: 404 });
      return new Response(null, { status: 204 });
    });
    const api = createMarplanner({
      baseUrl: "http://m",
      bootstrapKey: "k",
      loadCookie: () => "c=1",
      saveCookie: () => undefined,
      fetch: doFetch,
    });
    assert.equal(await api.createMeal({ date: "2026-11-28", slot: "dinner", note: "Pizza" }), "e1");
    assert.deepEqual(JSON.parse(seen[0].body ?? "{}"), {
      kind: "oneoff",
      date: "2026-11-28",
      slot: "dinner",
      note: "Pizza",
    });
    await api.skipPlanned("p1", "2026-11-28");
    assert.equal(seen[1].method, "PUT");
    assert.equal(seen[1].url, "http://m/api/meal-entries/p1/skips/2026-11-28");
    assert.equal(await api.deleteEvent("gone"), false);
    await api.deleteNote("m1", "2026-11-28");
    assert.equal(seen.at(-1)?.url, "http://m/api/daily-messages?memberId=m1&date=2026-11-28");
  });

  it("provisions once when several requests start together without a cookie", async () => {
    let stored: string | null = null;
    const { seen, doFetch } = scripted((request) =>
      request.url.endsWith("/api/auth/provision") ? provisioned() : Response.json({ plugins: [] })
    );
    const api = createMarplanner({
      baseUrl: "http://m",
      bootstrapKey: "k",
      loadCookie: () => stored,
      saveCookie: (cookie) => (stored = cookie),
      fetch: doFetch,
    });
    await Promise.all([
      api.pluginActive("meals-recipes"),
      api.pluginActive("daily-messages"),
      api.pluginActive("meals-recipes"),
      api.pluginActive("daily-messages"),
    ]);
    assert.equal(seen.filter((request) => request.url.endsWith("/api/auth/provision")).length, 1);
  });

  it("provisions once when several requests hit a revoked cookie together", async () => {
    let stored: string | null = "mp_device_key=revoked";
    const { seen, doFetch } = scripted((request) => {
      if (request.url.endsWith("/api/auth/provision")) return provisioned();
      return request.headers.Cookie === "mp_device_key=revoked"
        ? new Response(null, { status: 401 })
        : Response.json({ plugins: [] });
    });
    const api = createMarplanner({
      baseUrl: "http://m",
      bootstrapKey: "k",
      loadCookie: () => stored,
      saveCookie: (cookie) => (stored = cookie),
      fetch: doFetch,
    });
    const results = await Promise.all([
      api.pluginActive("meals-recipes"),
      api.pluginActive("daily-messages"),
      api.pluginActive("meals-recipes"),
    ]);
    assert.deepEqual(results, [false, false, false]);
    assert.equal(seen.filter((request) => request.url.endsWith("/api/auth/provision")).length, 1);
  });

  it("treats a revoked or expired key like an unknown one, but not a scope denial", async () => {
    const forbidden = (code: string) =>
      Response.json({ error: "forbidden", message: "x", code }, { status: 403 });
    assert.equal(await credentialRejected(new Response(null, { status: 401 })), true);
    assert.equal(await credentialRejected(forbidden("credential_invalid")), true);
    assert.equal(await credentialRejected(forbidden("scope_denied")), false);
    assert.equal(await credentialRejected(new Response("not json", { status: 403 })), false);
    assert.equal(await credentialRejected(new Response(null, { status: 404 })), false);
  });

  it("provisions again after its key was revoked (403 credential_invalid)", async () => {
    let stored: string | null = "mp_device_key=revoked";
    const { seen, doFetch } = scripted((request) => {
      if (request.url.endsWith("/api/auth/provision")) return provisioned();
      return request.headers.Cookie === "mp_device_key=revoked"
        ? Response.json(
            { error: "forbidden", message: "API key has been revoked", code: "credential_invalid" },
            { status: 403 }
          )
        : Response.json({ locale: { timezone: "Europe/Madrid", language: "es" } });
    });
    const api = createMarplanner({
      baseUrl: "http://m",
      bootstrapKey: "k",
      loadCookie: () => stored,
      saveCookie: (cookie) => (stored = cookie),
      fetch: doFetch,
    });
    assert.deepEqual(await api.household(), { timezone: "Europe/Madrid", language: "es" });
    assert.equal(seen.filter((request) => request.url.endsWith("/api/auth/provision")).length, 1);
  });

  it("maps the briefing preview and print answers, and filters briefing members", async () => {
    const answers: Record<string, Response> = {};
    const { seen, doFetch } = scripted((request) => {
      const key = `${request.method} ${request.url.replace("http://m", "")}`;
      const answer = answers[key];
      if (!answer) throw new Error(`unexpected ${key}`);
      return answer.clone();
    });
    const api = createMarplanner({
      baseUrl: "http://m",
      bootstrapKey: "k",
      loadCookie: () => "c=1",
      saveCookie: () => undefined,
      fetch: doFetch,
    });
    const preview = "GET /api/daily-briefing/m1/2026-11-27/preview.png";
    answers[preview] = new Response(new Blob(["PNG"]), { status: 200 });
    const png = await api.briefingPreview("m1", "2026-11-27");
    assert.equal(png.kind === "png" && (await png.png.text()), "PNG");
    answers[preview] = Response.json({ status: "rendering" }, { status: 202 });
    assert.deepEqual(await api.briefingPreview("m1", "2026-11-27"), { kind: "rendering" });
    answers[preview] = Response.json({ error: "not_found" }, { status: 404 });
    assert.deepEqual(await api.briefingPreview("m1", "2026-11-27"), { kind: "missing" });
    answers[preview] = Response.json({ error: "printable_raster_missing" }, { status: 409 });
    assert.deepEqual(await api.briefingPreview("m1", "2026-11-27"), { kind: "no-raster" });

    const print = "POST /api/daily-briefing/m1/2026-11-27/print";
    answers[print] = Response.json({ jobId: "j1", enqueued: true });
    assert.deepEqual(await api.printBriefing("m1", "2026-11-27"), { kind: "queued", jobId: "j1" });
    answers[print] = Response.json(
      { error: "printable_raster_missing", message: "x" },
      { status: 409 }
    );
    assert.deepEqual(await api.printBriefing("m1", "2026-11-27"), { kind: "no-raster" });
    answers[print] = Response.json({ error: "plugin_inactive", message: "x" }, { status: 409 });
    assert.deepEqual(await api.printBriefing("m1", "2026-11-27"), { kind: "inactive" });

    answers["GET /api/printing/jobs"] = Response.json({
      jobs: [
        { id: "j1", derivedState: "printed" },
        { id: "j2", derivedState: "pending" },
      ],
    });
    assert.equal((await api.printJob("j1"))?.derivedState, "printed");
    assert.equal(await api.printJob("missing"), null);
    answers["GET /api/printing/jobs"] = Response.json(
      { error: "plugin_unavailable" },
      { status: 503 }
    );
    assert.equal(await api.printJob("j1"), null);

    answers["GET /api/members"] = Response.json([
      { id: "m1", displayName: "Ana", lifecycle: "active" },
      { id: "m2", displayName: "Leo", lifecycle: "active" },
      { id: "m3", displayName: "Old", lifecycle: "archived" },
    ]);
    answers["GET /api/daily-briefing/opt-in"] = Response.json([
      { memberId: "m1", enabled: true },
      { memberId: "m2", enabled: false },
      { memberId: "m3", enabled: true },
    ]);
    assert.deepEqual(
      (await api.briefingMembers()).map((member) => member.id),
      ["m1"]
    );

    answers["POST /api/daily-briefing/generate"] = Response.json({
      skipped: true,
      reason: "paused",
      memberId: "m1",
      date: "2026-11-27",
    });
    assert.equal(await api.generateBriefing("m1", "2026-11-27"), "paused");
    assert.deepEqual(JSON.parse(seen.at(-1)?.body ?? "{}"), { memberId: "m1", date: "2026-11-27" });
    answers["POST /api/daily-briefing/generate-all"] = Response.json({ status: "already_running" });
    assert.equal(await api.generateAllBriefings("2026-11-27"), "busy");
  });
});
