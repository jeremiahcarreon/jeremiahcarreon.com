import { describe, expect, test } from "vitest";
import { cloudflareApi } from "./cloudflare-api.ts";

// One call to Cloudflare's API, for one zone. The token goes out with
// every call, so these tests hold where it can go: to Cloudflare's API
// host, over https, in one header, and never on to another address.

// Made-up values.
const TOKEN = "made-up-token-0123456789abcdefghij";
const ZONE_ID = "0123456789abcdef0123456789abcdef";

interface Asked {
  url: string;
  init: RequestInit;
}

/** A stand-in for fetch that gives one answer and writes down what it was asked. */
function standIn(answer: Response | Error) {
  const asked: Asked[] = [];
  const fetchIt = ((url: string | URL | Request, init?: RequestInit) => {
    asked.push({
      url:
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url,
      init: init ?? {},
    });
    return answer instanceof Error
      ? Promise.reject(answer)
      : Promise.resolve(answer);
  }) as typeof fetch;
  return { asked, fetchIt };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const headersOf = (init: RequestInit) =>
  Object.fromEntries(new Headers(init.headers).entries());

describe("where a call goes", () => {
  test("a read goes to Cloudflare's API, for this zone, over https", async () => {
    const { asked, fetchIt } = standIn(json(200, {}));
    await cloudflareApi(TOKEN, ZONE_ID, fetchIt)("GET", "/settings/nel");
    expect(asked.length).toBe(1);
    expect(asked[0]?.url).toBe(
      `https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/settings/nel`,
    );
    expect(asked[0]?.init.method).toBe("GET");
    expect(asked[0]?.init.body).toBeUndefined();
  });

  test("an empty path asks about the zone itself", async () => {
    const { asked, fetchIt } = standIn(json(200, {}));
    await cloudflareApi(TOKEN, ZONE_ID, fetchIt)("GET", "");
    expect(asked[0]?.url).toBe(
      `https://api.cloudflare.com/client/v4/zones/${ZONE_ID}`,
    );
  });

  test("a change sends the value as JSON", async () => {
    const { asked, fetchIt } = standIn(json(200, {}));
    await cloudflareApi(TOKEN, ZONE_ID, fetchIt)(
      "PATCH",
      "/settings/email_obfuscation",
      { value: "off" },
    );
    expect(asked[0]?.init.method).toBe("PATCH");
    expect(asked[0]?.init.body).toBe('{"value":"off"}');
    expect(headersOf(asked[0]?.init ?? {})["content-type"]).toBe(
      "application/json",
    );
  });
});

describe("a call about DNS records", () => {
  test("a new record is sent as JSON, with POST, to the address of the list", async () => {
    const { asked, fetchIt } = standIn(json(200, {}));
    await cloudflareApi(TOKEN, ZONE_ID, fetchIt)("POST", "/dns_records", {
      type: "TXT",
      name: "_dmarc.example.test",
    });
    expect(asked.length).toBe(1);
    expect(asked[0]?.url).toBe(
      `https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/dns_records`,
    );
    expect(asked[0]?.init.method).toBe("POST");
    expect(asked[0]?.init.body).toBe(
      '{"type":"TXT","name":"_dmarc.example.test"}',
    );
    expect(headersOf(asked[0]?.init ?? {}).authorization).toBe(
      `Bearer ${TOKEN}`,
    );
  });

  test("a change to one record goes to that record's address", async () => {
    const { asked, fetchIt } = standIn(json(200, {}));
    const record = "fedcba9876543210fedcba9876543210";
    await cloudflareApi(TOKEN, ZONE_ID, fetchIt)(
      "PATCH",
      `/dns_records/${record}`,
      { content: "x" },
    );
    expect(asked[0]?.url).toBe(
      `https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/dns_records/${record}`,
    );
    expect(asked[0]?.init.method).toBe("PATCH");
  });
});

describe("where the token goes", () => {
  test("in the Authorization header, and not in the address or the body", async () => {
    const { asked, fetchIt } = standIn(json(200, {}));
    await cloudflareApi(TOKEN, ZONE_ID, fetchIt)("PATCH", "/settings/nel", {
      value: { enabled: false },
    });
    expect(headersOf(asked[0]?.init ?? {}).authorization).toBe(
      `Bearer ${TOKEN}`,
    );
    expect(asked[0]?.url).not.toContain(TOKEN);
    expect(asked[0]?.init.body).toBe('{"value":{"enabled":false}}');
  });

  test("never on to another address: a redirect is not followed", async () => {
    const { asked, fetchIt } = standIn(json(200, {}));
    await cloudflareApi(TOKEN, ZONE_ID, fetchIt)("GET", "/settings/nel");
    expect(asked[0]?.init.redirect).toBe("manual");
  });

  test.each([
    ["a path with no slash at the start", "settings/nel"],
    ["a path that climbs out of the zone", "/../../user/tokens"],
    ["a path with a query", "/settings/nel?x=1"],
    ["a path with a host in it", "//evil.example/x"],
    ["a path with a capital letter", "/settings/NEL"],
    ["a path with a space", "/settings/n el"],
  ])("%s is refused before any request is made", async (_label, path) => {
    const { asked, fetchIt } = standIn(json(200, {}));
    const answer = await cloudflareApi(TOKEN, ZONE_ID, fetchIt)("GET", path);
    expect(answer).toEqual({ status: 0, body: undefined });
    expect(asked).toEqual([]);
  });

  test.each([
    ["a short ID", "0123"],
    ["an ID with a slash", `${ZONE_ID.slice(0, 30)}/x`],
    ["an ID with a capital letter", ZONE_ID.toUpperCase().replace("0", "A")],
    ["nothing", ""],
  ])("with %s for the zone, no request is made", async (_label, zoneId) => {
    const { asked, fetchIt } = standIn(json(200, {}));
    const answer = await cloudflareApi(TOKEN, zoneId, fetchIt)("GET", "");
    expect(answer).toEqual({ status: 0, body: undefined });
    expect(asked).toEqual([]);
  });
});

describe("what comes back", () => {
  test("the status and the JSON of an answer", async () => {
    const body = { success: true, result: { id: "nel", value: "off" } };
    const { fetchIt } = standIn(json(200, body));
    expect(
      await cloudflareApi(TOKEN, ZONE_ID, fetchIt)("GET", "/settings/nel"),
    ).toEqual({ status: 200, body });
  });

  test("the status and the JSON of a refusal", async () => {
    const body = { success: false, errors: [{ code: 9109, message: "No" }] };
    const { fetchIt } = standIn(json(403, body));
    expect(
      await cloudflareApi(TOKEN, ZONE_ID, fetchIt)("GET", "/settings/nel"),
    ).toEqual({ status: 403, body });
  });

  test("an answer that is not JSON: its status, and no body", async () => {
    const { fetchIt } = standIn(new Response("<html>", { status: 502 }));
    expect(
      await cloudflareApi(TOKEN, ZONE_ID, fetchIt)("GET", "/settings/nel"),
    ).toEqual({ status: 502, body: undefined });
  });

  test("no answer: the status 0, and no body", async () => {
    const { fetchIt } = standIn(new TypeError("fetch failed"));
    expect(
      await cloudflareApi(TOKEN, ZONE_ID, fetchIt)("GET", "/settings/nel"),
    ).toEqual({ status: 0, body: undefined });
  });

  test("a call is given up on after a time", async () => {
    const { asked, fetchIt } = standIn(json(200, {}));
    await cloudflareApi(TOKEN, ZONE_ID, fetchIt)("GET", "/settings/nel");
    expect(asked[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });
});
