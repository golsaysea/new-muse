import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  apiScopeOf,
  authorizationServerMetadata,
  OAUTH_CLIENT_IDLE_S,
  OAUTH_CLIENT_MAX,
  bearerChallenge,
  cleanClientName,
  digest,
  digestMatches,
  looksLikeJwt,
  numericCode,
  opaque,
  parseForm,
  parseScopes,
  pkceMatches,
  protectedResourceMetadata,
  redirectAllowed,
  scopeText,
  validRedirectUri,
  pkceChallenge,
  OAUTH_CONSENT_TTL_S,
} from "../src/shared/api/oauth";
import { loadOrCreateKeyPair } from "../src/main/api/oauth/keys";
import { signAccessToken, verifyAccessToken, type AccessClaims } from "../src/main/api/oauth/jwt";
import { openDatabase } from "../src/main/db";
import { makeApi, mcpPost, type ApiRig } from "./apiHelpers";
import { makeHarness, sqlite } from "./helpers";
import type { ApiStatus } from "../src/shared/types";

// Build 3.1 — the app's own OAuth 2.1 server (spec rev 8 R131–R141, spec rev 9 AC-OAS-*).
// Each install signs its own tokens, there are no client secrets, and nothing is granted until the six-digit
// code the app window shows is typed into the consent page in the browser.

describe("AC-OAS-01 — redirect URIs, PKCE and scopes are decided before anything is shown", () => {
  it("accepts https and loopback http, refuses everything else", () => {
    expect(validRedirectUri("https://chatgpt.com/connector/oauth/callback")).toBe(true);
    expect(validRedirectUri("http://127.0.0.1:8765/callback")).toBe(true);
    expect(validRedirectUri("http://localhost:3000/cb")).toBe(true);
    expect(validRedirectUri("http://evil.test/cb")).toBe(false);
    expect(validRedirectUri("https://app.test/cb#frag")).toBe(false);
    expect(validRedirectUri("not a url")).toBe(false);
  });

  it("matches a registered redirect URI exactly — no prefix tricks", () => {
    const uris = ["https://app.example.com/cb"];
    expect(redirectAllowed(uris, "https://app.example.com/cb")).toBe(true);
    expect(redirectAllowed(uris, "https://app.example.com/cb?x=1")).toBe(false);
    expect(redirectAllowed(uris, "https://app.example.com.evil.test/cb")).toBe(false);
    expect(redirectAllowed(uris, "http://app.example.com/cb")).toBe(false);
    expect(redirectAllowed([], "https://app.example.com/cb")).toBe(false);
  });

  it("S256 only: the verifier must hash to the challenge the request carried", () => {
    const v = opaque(32);
    const c = pkceChallenge(v, "S256")!;
    expect(pkceMatches(v, c, "S256")).toBe(true);
    expect(pkceMatches("x" + v, c, "S256")).toBe(false);
    expect(pkceMatches(v, c, "plain")).toBe(false);
    expect(pkceMatches("", c, "S256")).toBe(false);
    expect(v.length).toBeGreaterThanOrEqual(43);
    expect(pkceChallenge(v, "plain")).toBeNull();
  });

  it("unknown scope words grant nothing, and read/generate map onto the app's own scope names", () => {
    expect(parseScopes("read generate delete")).toEqual(["read", "generate"]);
    expect(parseScopes(null)).toEqual([]);
    expect(scopeText(["generate", "read"]).split(" ").sort()).toEqual(["generate", "read"]);
    expect(apiScopeOf(["generate"])).toBe("generate");
    expect(apiScopeOf(["read"])).toBe("read");
    expect(apiScopeOf([])).toBe("read");
  });

  it("a client name is one clean line, and a missing one gets a neutral label", () => {
    expect(cleanClientName("  My\n Agent <b>  ")).toBe("My Agent b");
    expect(cleanClientName("")).toBe("Ứng dụng agent");
    expect(cleanClientName("x".repeat(200))).toHaveLength(60);
  });

  it("code digests decide equality, and a pairing code is always six digits", () => {
    expect(digestMatches("123456", digest("123456"))).toBe(true);
    expect(digestMatches("123456", digest("654321"))).toBe(false);
    for (let i = 0; i < 200; i++) expect(numericCode(6)).toMatch(/^[0-9]{6}$/);
    expect(looksLikeJwt("a.b.c")).toBe(true);
    expect(looksLikeJwt("msk_abcdef")).toBe(false);
    expect(parseForm("a=1&b=x%2Fy").b).toBe("x/y");
  });

  it("discovery only advertises what this server actually does", () => {
    const as = authorizationServerMetadata("https://muse.example");
    expect(as.issuer).toBe("https://muse.example");
    expect(as.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
    expect(as.code_challenge_methods_supported).toEqual(["S256"]);
    expect(as.token_endpoint_auth_methods_supported).toEqual(["none"]);
    expect(as).not.toHaveProperty("device_authorization_endpoint");
    expect(as).not.toHaveProperty("introspection_endpoint");
    expect(Object.keys(as).sort()).toEqual(
      [
        "authorization_endpoint", "code_challenge_methods_supported", "grant_types_supported", "issuer", "jwks_uri",
        "registration_endpoint", "response_types_supported", "revocation_endpoint", "scopes_supported",
        "service_documentation", "token_endpoint", "token_endpoint_auth_methods_supported",
        "token_endpoint_auth_signing_alg_values_supported",
      ].sort(),
    );
    const pr = protectedResourceMetadata("https://muse.example");
    expect(pr.resource).toBe("https://muse.example/mcp"); // RFC 9728: the resource is the MCP endpoint itself
    expect(pr.authorization_servers).toEqual(["https://muse.example"]);
    expect(bearerChallenge("https://muse.example", "invalid_token")).toContain(
      'error="invalid_token", resource_metadata="https://muse.example/.well-known/oauth-protected-resource"',
    );
  });
});

describe("AC-OAS-02 — every install signs its own tokens", () => {
  const store = () => {
    const m = new Map<string, string>();
    return {
      set: (k: string, v: string) => void m.set(k, v),
      get: (k: string) => m.get(k) ?? null,
      delete: (k: string) => void m.delete(k),
    };
  };

  it("the same key pair comes back after a restart, and a foreign key pair cannot verify its token", () => {
    const vault = store();
    const k1 = loadOrCreateKeyPair(vault);
    expect(loadOrCreateKeyPair(vault).kid).toBe(k1.kid);
    expect(vault.get("oauth-es256")).toBeTruthy();
    const other = loadOrCreateKeyPair(store());
    expect(other.kid).not.toBe(k1.kid);

    const claims: AccessClaims = {
      iss: "https://muse.example", aud: "https://muse.example", sub: "oc_1", client_id: "oc_1",
      scope: "read generate", iat: 1_000, exp: 2_000, jti: "tok_1",
    };
    const token = signAccessToken(k1, claims);
    const expect_ = { iss: "https://muse.example", aud: "https://muse.example" };
    expect(verifyAccessToken(token, k1, { ...expect_, now: 1_500_000 }).ok).toBe(true);
    expect(verifyAccessToken(token, other, { ...expect_, now: 1_500_000 })).toEqual({ ok: false, error: "invalid_token" });
    expect(verifyAccessToken(token, k1, { iss: "https://other.example", aud: "https://other.example", now: 1_500_000 }).ok).toBe(false);
    expect(verifyAccessToken(token, k1, { ...expect_, now: 2_100_000 }).ok).toBe(false);
    expect(verifyAccessToken(token + "x", k1, { ...expect_, now: 1_500_000 }).ok).toBe(false);
    expect(verifyAccessToken(token, k1, { ...expect_, now: 1_500_000, revokedDigest: () => true }).ok).toBe(false);
  });

  it("publishes the public key as a JWK a client can verify with (thumbprint = kid)", () => {
    const k = loadOrCreateKeyPair(store());
    expect(k.jwk.kid).toBe(k.kid);
    expect(k.jwk.kty).toBe("EC");
    expect(k.jwk.crv).toBe("P-256");
    expect(k.jwk.x.length).toBeGreaterThan(10);
    expect(k.jwk.y.length).toBeGreaterThan(10);
  });
});

describe("AC-OAS-03 — the connection flow over HTTP", () => {
  const cb = "https://connector.test/cb";
  const form = (rig: ApiRig, route: string, body: Record<string, string>) =>
    rig.req("POST", route, {
      body: new URLSearchParams(body).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded", origin: rig.base, "accept-language": "en" },
    });

  async function start(rig: ApiRig, scope = "read generate") {
    const reg = await rig.req("POST", "/oauth/register", { json: { client_name: "Test Agent", redirect_uris: [cb], scope } });
    expect(reg.status).toBe(201);
    expect(reg.json.token_endpoint_auth_method).toBe("none");
    const clientId = reg.json.client_id as string;
    expect(clientId).toMatch(/^oc_/);
    const v = opaque(32);
    const q = new URLSearchParams({
      response_type: "code", client_id: clientId, redirect_uri: cb, scope, state: "st-7",
      code_challenge: pkceChallenge(v, "S256")!, code_challenge_method: "S256",
    });
    const page = await rig.req("GET", `/oauth/authorize?${q}`, { headers: { "accept-language": "en" } });
    expect(page.status).toBe(200);
    const html = page.body.toString();
    expect(html).toContain('name="pairing"');
    const pending = rig.api.oauth.pending();
    expect(pending).toHaveLength(1);
    expect(pending[0].pairing).toMatch(/^[0-9]{6}$/);
    expect(pending[0].clientName).toBe("Test Agent");
    return { clientId, verifier: v, consentId: pending[0].id, pairing: pending[0].pairing, html };
  }

  /** Where the page an approval ends on sends the browser: its refresh target, which must equal its Continue link. */
  function returnTarget(html: string): string {
    const unesc = (x: string) => x.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    const meta = /<meta http-equiv="refresh" content="0;url=([^"]+)">/.exec(html);
    const link = /<a class="ok" id="continue" href="([^"]+)">/.exec(html);
    expect(meta, "refresh target").not.toBeNull();
    expect(link, "continue link").not.toBeNull();
    expect(unesc(meta![1])).toBe(unesc(link![1]));
    return unesc(meta![1]);
  }

  async function approve(rig: ApiRig, s: Awaited<ReturnType<typeof start>>) {
    const out = await form(rig, "/oauth/authorize", { authorization_id: s.consentId, decision: "approve", pairing: s.pairing });
    expect(out.status).toBe(200);
    expect(out.headers.location).toBeUndefined();
    const loc = new URL(returnTarget(out.body.toString()));
    expect(loc.origin + loc.pathname).toBe(cb);
    expect(loc.searchParams.get("state")).toBe("st-7");
    return loc.searchParams.get("code")!;
  }

  it("AC-OAU-01: the form names this app as its origin, and an approval ends on a page that sends the browser to the app", async () => {
    const rig = await makeApi(await makeHarness());
    const s = await start(rig);
    const q = new URLSearchParams({
      response_type: "code", client_id: s.clientId, redirect_uri: cb, scope: "read", state: "st-8",
      code_challenge: pkceChallenge(opaque(32), "S256")!, code_challenge_method: "S256",
    });
    const page = await rig.req("GET", `/oauth/authorize?${q}`);
    // `no-referrer` made Chromium send `Origin: null` with the form (the 403 in the owner's screenshot).
    expect(page.headers["referrer-policy"]).toBe("same-origin");
    // the form itself may still only post back here
    expect(page.headers["content-security-policy"]).toContain("form-action 'self'");
    const out = await form(rig, "/oauth/authorize", { authorization_id: s.consentId, decision: "approve", pairing: s.pairing });
    // Never a 302: Chromium applies `form-action 'self'` to redirects after a form post and blocked the hop to the app.
    expect(out.status).toBe(200);
    expect(out.headers.location).toBeUndefined();
    // the hop to the connecting app itself still carries no referrer, and the page with the code is never stored
    expect(out.headers["referrer-policy"]).toBe("no-referrer");
    expect(out.headers["cache-control"]).toBe("no-store");
    const html = out.body.toString();
    expect(html).toContain("Test Agent is connected");
    expect(html).not.toContain("<form");
    const target = new URL(returnTarget(html));
    expect(target.origin + target.pathname).toBe(cb);
    expect(target.searchParams.get("state")).toBe("st-7");
    expect(target.searchParams.get("code")).toHaveLength(43);
    await rig.close();
  });

  it("AC-OAU-01: an app name, redirect or state with HTML in it cannot break out of the return page", async () => {
    const rig = await makeApi(await makeHarness());
    const evilCb = "https://connector.test/cb?x=%22%3E%3Cscript%3Ealert(1)%3C/script%3E&y='z";
    const reg = await rig.req("POST", "/oauth/register", { json: { client_name: 'A"><b>x</b>', redirect_uris: [evilCb], scope: "read" } });
    expect(reg.status).toBe(201);
    const q = new URLSearchParams({
      response_type: "code", client_id: reg.json.client_id, redirect_uri: evilCb, scope: "read", state: `"><i>s</i>`,
      code_challenge: pkceChallenge(opaque(32), "S256")!, code_challenge_method: "S256",
    });
    expect((await rig.req("GET", `/oauth/authorize?${q}`)).status).toBe(200);
    const p = rig.api.oauth.pending()[0];
    const out = await form(rig, "/oauth/authorize", { authorization_id: p.id, decision: "approve", pairing: p.pairing });
    expect(out.status).toBe(200);
    const html = out.body.toString();
    expect(html).not.toMatch(/<script|<b>|<i>/);
    const target = new URL(returnTarget(html));
    expect(target.origin + target.pathname).toBe("https://connector.test/cb");
    expect(target.searchParams.get("state")).toBe(`"><i>s</i>`);
    expect(target.searchParams.get("y")).toBe("'z");
    await rig.close();
  });

  it("AC-OAU-02: a form posted from any other origin — or from an opaque one — is still refused before the code is read", async () => {
    const rig = await makeApi(await makeHarness());
    const s = await start(rig);
    const body = new URLSearchParams({ authorization_id: s.consentId, decision: "approve", pairing: s.pairing }).toString();
    for (const origin of ["https://evil.example", "null", `http://127.0.0.1:${rig.port + 1}`, `https://127.0.0.1:${rig.port}`]) {
      const r = await rig.req("POST", "/oauth/authorize", { body, headers: { "content-type": "application/x-www-form-urlencoded", origin } });
      expect(r.status, origin).toBe(403);
      expect(r.json.code, origin).toBe("origin_forbidden");
    }
    // nothing was decided and no try was spent: the request is still waiting with all five tries
    expect(rig.api.oauth.pending()).toHaveLength(1);
    expect(rig.api.oauth.pending()[0].triesLeft).toBe(5);
    await rig.close();
  });

  it("rate limits unauthenticated OAuth floods per peer IP", async () => {
    const rig = await makeApi(await makeHarness());
    for (let i = 0; i < 30; i++) {
      const ok = await rig.req("GET", "/.well-known/oauth-authorization-server");
      expect(ok.status).toBe(200);
    }
    const throttled = await rig.req("POST", "/oauth/register", { json: { client_name: "Flood", redirect_uris: [cb] } });
    expect(throttled.status).toBe(429);
    expect(throttled.json.code).toBe("rate_limited");
    expect(Number(throttled.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    await rig.close();
  });

  it("shows no consent page for an unknown app, a missing PKCE challenge or an unregistered redirect", async () => {
    const rig = await makeApi(await makeHarness());
    const unknown = await rig.req("GET", `/oauth/authorize?response_type=code&client_id=oc_nope&redirect_uri=${encodeURIComponent(cb)}`, {
      headers: { "accept-language": "en" },
    });
    expect(unknown.status).toBe(400);
    expect(unknown.body.toString()).toContain("Unknown app");

    const reg = await rig.req("POST", "/oauth/register", { json: { client_name: "Test Agent", redirect_uris: [cb] } });
    const id = reg.json.client_id as string;
    const noPkce = await rig.req("GET", `/oauth/authorize?response_type=code&client_id=${id}&redirect_uri=${encodeURIComponent(cb)}`, {
      headers: { "accept-language": "en" },
    });
    expect(noPkce.status).toBe(400);
    expect(noPkce.body.toString()).toContain("PKCE is required");

    const badRedirect = await rig.req(
      "GET",
      `/oauth/authorize?response_type=code&client_id=${id}&redirect_uri=${encodeURIComponent("https://elsewhere.test/cb")}&code_challenge=abc&code_challenge_method=S256`,
      { headers: { "accept-language": "en" } },
    );
    expect(badRedirect.status).toBe(400);
    expect(badRedirect.body.toString()).toContain("redirect_uri does not match");
    expect(rig.api.oauth.pending()).toHaveLength(0);
    await rig.close();
  });

  it("a wrong code keeps the page open with one try fewer; the right code issues a single-use code", async () => {
    const rig = await makeApi(await makeHarness());
    const s = await start(rig);
    expect(s.html).not.toContain(s.pairing); // the page never carries the code — only the app window shows it

    const wrong = await form(rig, "/oauth/authorize", { authorization_id: s.consentId, decision: "approve", pairing: "000000" });
    expect(wrong.status).toBe(400);
    expect(wrong.body.toString()).toContain("That code is not right");
    expect(rig.api.oauth.pending()[0].triesLeft).toBe(4);

    const code = await approve(rig, s);
    expect(code).toHaveLength(43); // opaque(32) base64url
    expect(rig.api.oauth.pending()).toHaveLength(0);

    const tok = await form(rig, "/oauth/token", { grant_type: "authorization_code", code, redirect_uri: cb, code_verifier: s.verifier });
    expect(tok.status).toBe(200);
    expect(tok.json.token_type).toBe("Bearer");
    expect(tok.json.expires_in).toBe(3600);
    expect(tok.json.scope).toBe("read generate");
    expect(looksLikeJwt(tok.json.access_token as string)).toBe(true);

    const spent = await form(rig, "/oauth/token", { grant_type: "authorization_code", code, redirect_uri: cb, code_verifier: s.verifier });
    expect(spent.status).toBe(400);
    expect(spent.json.error).toBe("invalid_grant");
    await rig.close();
  });

  it("the token opens MCP, a failed PKCE check burns the code, and a bare call gets the discovery challenge", async () => {
    const rig = await makeApi(await makeHarness());
    const s = await start(rig);
    const code = await approve(rig, s);

    const liar = await form(rig, "/oauth/token", { grant_type: "authorization_code", code, redirect_uri: cb, code_verifier: "x".repeat(64) });
    expect(liar.status).toBe(400);
    expect(liar.json.error).toBe("invalid_grant");
    // a client that failed the PKCE check gets no second try with the same code
    const retry = await form(rig, "/oauth/token", { grant_type: "authorization_code", code, redirect_uri: cb, code_verifier: s.verifier });
    expect(retry.status).toBe(400);
    expect(retry.json.error).toBe("invalid_grant");

    const again = await start(rig);
    const code2 = await approve(rig, again);
    const tok = await form(rig, "/oauth/token", { grant_type: "authorization_code", code: code2, redirect_uri: cb, code_verifier: again.verifier });
    const access = tok.json.access_token as string;
    expect(rig.api.oauth.context(access, rig.base)).toMatchObject({ name: "Test Agent", scope: "generate", oauth: true });

    const ok = await mcpPost(rig, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { token: access });
    expect(ok.status).toBe(200);
    expect(ok.body.toString()).toContain("muse_");

    const anon = await mcpPost(rig, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { token: null });
    expect(anon.status).toBe(401);
    expect(String(anon.headers["www-authenticate"])).toContain(`${rig.base}/.well-known/oauth-protected-resource`);
    await rig.close();
  });

  it("the request log names the connected app that called, the way it names a key", async () => {
    const rig = await makeApi(await makeHarness());
    const s = await start(rig);
    const code = await approve(rig, s);
    const tok = await form(rig, "/oauth/token", { grant_type: "authorization_code", code, redirect_uri: cb, code_verifier: s.verifier });
    const ok = await mcpPost(rig, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { token: tok.json.access_token as string });
    expect(ok.status).toBe(200);
    const row = rig.api.requestLog(20).find((r) => r.method === "POST" && r.status === 200 && r.route.includes("mcp"));
    expect(row, "the MCP call is in the log").toBeDefined();
    expect(row!.keyName).toBe("Test Agent");
    // …and a call nobody is behind stays nameless.
    await mcpPost(rig, { jsonrpc: "2.0", id: 2, method: "tools/list" }, { token: null });
    expect(rig.api.requestLog(20).find((r) => r.status === 401)!.keyName).toBeNull();
    await rig.close();
  });

  it("a read-only connection cannot pass the app's generate check", async () => {
    const rig = await makeApi(await makeHarness());
    const s = await start(rig, "read");
    const code = await approve(rig, s);
    const tok = await form(rig, "/oauth/token", { grant_type: "authorization_code", code, redirect_uri: cb, code_verifier: s.verifier });
    expect(rig.api.oauth.context(tok.json.access_token as string, rig.base)).toMatchObject({ scope: "read" });
    await rig.close();
  });

  it("refresh rotates the token, and reusing a rotated one past its grace closes the whole family", async () => {
    const h = await makeHarness();
    const rig = await makeApi(h);
    const s = await start(rig);
    const code = await approve(rig, s);
    const tok = await form(rig, "/oauth/token", { grant_type: "authorization_code", code, redirect_uri: cb, code_verifier: s.verifier });
    const access = tok.json.access_token as string;
    const r1 = tok.json.refresh_token as string;

    const r2 = (await form(rig, "/oauth/token", { grant_type: "refresh_token", refresh_token: r1 })).json.refresh_token as string;
    expect(r2).toBeTruthy();
    expect(r2).not.toBe(r1);
    // inside the 60 s grace a client that retried with the old token is still served
    const r3 = (await form(rig, "/oauth/token", { grant_type: "refresh_token", refresh_token: r1 })).json.refresh_token as string;
    expect(r3).toBeTruthy();
    expect(rig.api.oauth.context(access, rig.base)).not.toBeNull();

    // past the grace window, one reused token means the family leaked: everything in it dies (R138)
    h.clock.t += 61_000;
    const reuse = await form(rig, "/oauth/token", { grant_type: "refresh_token", refresh_token: r1 });
    expect(reuse.status).toBe(400);
    expect(reuse.json.error).toBe("invalid_grant");
    // the open window hears about it: the app leaves "Connected apps" without reopening Settings
    await new Promise((r) => setTimeout(r, 300));
    const afterReuse = rig.apiEvents.filter((e) => e.type === "api").at(-1)?.payload as ApiStatus | undefined;
    expect(afterReuse?.oauth?.clients).toEqual([]);
    const alsoDead = await form(rig, "/oauth/token", { grant_type: "refresh_token", refresh_token: r2 });
    expect(alsoDead.status).toBe(400);
    expect(rig.api.oauth.context(access, rig.base)).toBeNull();
    await rig.close();
  });

  it("removing the app in the window blocks its tokens at the next call", async () => {
    const rig = await makeApi(await makeHarness());
    const s = await start(rig);
    const code = await approve(rig, s);
    const tok = await form(rig, "/oauth/token", { grant_type: "authorization_code", code, redirect_uri: cb, code_verifier: s.verifier });
    const access = tok.json.access_token as string;
    expect(rig.api.oauth.context(access, rig.base)).not.toBeNull();
    expect(rig.api.oauth.clients().map((c) => c.name)).toEqual(["Test Agent"]);

    rig.api.revokeClient(s.clientId);
    expect(rig.api.oauth.context(access, rig.base)).toBeNull();
    expect(rig.api.oauth.clients()).toHaveLength(0);
    const blocked = await mcpPost(rig, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { token: access });
    expect(blocked.status).toBe(401);
    await rig.close();
  });

  it("the app window lists what is waiting and what is connected", async () => {
    const rig = await makeApi(await makeHarness());
    const s = await start(rig);
    const st = rig.api.status();
    expect(st.oauth?.pending[0]).toMatchObject({ clientName: "Test Agent", pairing: s.pairing, triesLeft: 5 });
    expect(st.oauth?.pending[0].redirectHost).toBe("https://connector.test");
    // Registered and waiting for an answer is not connected: it is under “waiting”, not in the list of apps.
    expect(st.oauth?.clients).toEqual([]);

    // Refused: nothing waits any more and nothing is connected.
    const dismissed = rig.api.dismissConsent(s.consentId);
    expect(dismissed.oauth?.pending).toHaveLength(0);
    expect(dismissed.oauth?.clients).toEqual([]);
    await rig.close();
  });

  it("the open window is told when a request starts waiting, changes, is answered and connects — no reopening Settings", async () => {
    const rig = await makeApi(await makeHarness());
    // The window draws only what main sends as `api` events, so each step must send one.
    const sent = async () => {
      await new Promise((r) => setTimeout(r, 300)); // past the controller's 150 ms coalescing
      const last = rig.apiEvents.filter((e) => e.type === "api").at(-1);
      rig.apiEvents.length = 0;
      return last?.payload as ApiStatus | undefined;
    };
    await sent();

    const s = await start(rig);
    const waiting = await sent();
    expect(waiting?.oauth?.pending).toHaveLength(1);
    expect(waiting?.oauth?.pending[0]).toMatchObject({ clientName: "Test Agent", pairing: s.pairing, triesLeft: 5 });

    const wrong = await form(rig, "/oauth/authorize", { authorization_id: s.consentId, decision: "approve", pairing: "000000" });
    expect(wrong.status).toBe(400);
    expect((await sent())?.oauth?.pending[0].triesLeft).toBe(4);

    const code = await approve(rig, s);
    const answered = await sent();
    expect(answered?.oauth?.pending).toEqual([]);
    expect(answered?.oauth?.clients).toEqual([]);

    const tok = await form(rig, "/oauth/token", { grant_type: "authorization_code", code, redirect_uri: cb, code_verifier: s.verifier });
    expect(tok.status).toBe(200);
    expect((await sent())?.oauth?.clients.map((c) => c.name)).toEqual(["Test Agent"]);

    // A request refused on the consent page leaves the window too.
    const d = await start(rig);
    expect((await sent())?.oauth?.pending).toHaveLength(1);
    const deny = await form(rig, "/oauth/authorize", { authorization_id: d.consentId, decision: "deny" });
    expect(deny.status).toBe(200);
    expect((await sent())?.oauth?.pending).toEqual([]);
    await rig.close();
  });

  it("a request nobody answers leaves the open window when its time runs out, with no other event", async () => {
    const h = await makeHarness();
    const rig = await makeApi(h);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const last = () => rig.apiEvents.filter((e) => e.type === "api").at(-1)?.payload as ApiStatus | undefined;
      await start(rig);
      await vi.advanceTimersByTimeAsync(300);
      expect(last()?.oauth?.pending).toHaveLength(1);
      rig.apiEvents.length = 0;

      // one second before the deadline nothing is sent and the request still shows
      h.clock.t += (OAUTH_CONSENT_TTL_S - 1) * 1000;
      await vi.advanceTimersByTimeAsync((OAUTH_CONSENT_TTL_S - 1) * 1000);
      expect(last()).toBeUndefined();

      h.clock.t += 2000;
      await vi.advanceTimersByTimeAsync(2000);
      expect(last()?.oauth?.pending).toEqual([]);

      // nothing waits any more, so no timer keeps firing
      rig.apiEvents.length = 0;
      h.clock.t += OAUTH_CONSENT_TTL_S * 1000;
      await vi.advanceTimersByTimeAsync(OAUTH_CONSENT_TTL_S * 1000);
      expect(last()).toBeUndefined();
    } finally {
      vi.useRealTimers();
      await rig.close();
    }
  });

  it("the list of apps holds only apps the user approved, with what was granted, until the approval is gone", async () => {
    const h = await makeHarness();
    const rig = await makeApi(h);
    const s = await start(rig);
    const code = await approve(rig, s);
    expect(rig.api.oauth.clients()).toEqual([]); // approved, but the app has not come back for its tokens yet
    const tok = await form(rig, "/oauth/token", { grant_type: "authorization_code", code, redirect_uri: cb, code_verifier: s.verifier });
    expect(tok.status).toBe(200);
    expect(rig.api.oauth.clients()).toHaveLength(1);
    expect(rig.api.oauth.clients()[0]).toMatchObject({ id: s.clientId, name: "Test Agent", scope: ["read", "generate"], activeTokens: 1 });
    // One day short of 30 days of silence it is still connected; a day past, the approval has run out.
    expect(rig.api.oauth.clients(h.clock.t + 29 * 86_400_000)).toHaveLength(1);
    expect(rig.api.oauth.clients(h.clock.t + 31 * 86_400_000)).toEqual([]);
    await rig.close();
  });

  it("registrations nobody approved do not fill the 50 places for good: the oldest makes room, a connected app never does", async () => {
    const h = await makeHarness();
    const rig = await makeApi(h);
    const s = await start(rig);
    const code = await approve(rig, s);
    expect((await form(rig, "/oauth/token", { grant_type: "authorization_code", code, redirect_uri: cb, code_verifier: s.verifier })).status).toBe(200);

    const register = (name: string) => rig.api.oauth.register({ client_name: name, redirect_uris: [cb] }).client_id as string;
    const refusal = (name: string) => {
      try {
        register(name);
        return null;
      } catch (e) {
        return e as { status: number; code: string; description: string };
      }
    };
    const page = (clientId: string) => {
      const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: cb, scope: "read", state: "x", code_challenge: pkceChallenge(opaque(32), "S256")!, code_challenge_method: "S256" });
      return rig.req("GET", `/oauth/authorize?${q}`, { headers: { "accept-language": "en" } });
    };
    const idle: string[] = [];
    for (let i = 1; i < OAUTH_CLIENT_MAX; i++) {
      h.clock.t += 1000;
      idle.push(register(`Bỏ dở ${i}`));
    }

    // All 50 places taken and the other 49 registered only a moment ago (they may still be about to ask): refused, nothing dropped.
    expect(refusal("Thứ 51")).toMatchObject({ status: 400, code: "invalid_client_metadata", description: "New-muse này đã đủ 50 ứng dụng — ngắt kết nối một ứng dụng trong Cài đặt › API & agent" });
    expect((await page(idle[0])).status).toBe(200);
    rig.api.dismissConsent(rig.api.oauth.pending()[0].id);

    // Ten minutes later they are plainly abandoned: the one registered first makes room, and only that one.
    h.clock.t += OAUTH_CLIENT_IDLE_S * 1000;
    expect(register("Thứ 51")).toMatch(/^oc_/);
    expect((await page(idle[0])).status).toBe(400);
    expect((await page(idle[1])).status).toBe(200);
    // The connected app is untouched however old it is, and the list still shows it alone.
    expect(rig.api.oauth.clients().map((c) => c.id)).toEqual([s.clientId]);
    expect(rig.api.oauth.subject(s.clientId)).toEqual({ scope: "generate" });

    // An app waiting for the user's answer keeps its place too: with one more wanted, the next idle one goes instead.
    expect(register("Thứ 52")).toMatch(/^oc_/);
    expect((await page(idle[1])).status).toBe(200);
    expect((await page(idle[2])).status).toBe(400);
    await rig.close();
  });
});

describe("AC-OAS-04 — migration 6 creates the OAuth tables", () => {
  it("a store opened from schema 5 gains the four OAuth tables and keeps its rows", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muse-oauth-"));
    const file = path.join(dir, "data", "muse.sqlite");
    const backups = path.join(dir, "backups");
    const v5 = openDatabase(sqlite, file, backups, { targetVersion: 5 });
    v5.db.prepare("INSERT INTO accounts(id,alias,alias_key,state,capabilities,created_at,rev) VALUES('a1','Mây','mây','ready','{}',1,1)").run();
    v5.db.close();

    const v6 = openDatabase(sqlite, file, backups);
    expect(v6.migratedFrom).toBe(5);
    const tables = (v6.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'oauth_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    expect(tables).toEqual(["oauth_clients", "oauth_codes", "oauth_consents", "oauth_tokens"]);
    expect((v6.db.prepare("SELECT alias FROM accounts WHERE id='a1'").get() as { alias: string }).alias).toBe("Mây");
    v6.db.close();
  });

  it("a fresh store already has them, empty", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muse-oauth2-"));
    const r = openDatabase(sqlite, path.join(dir, "muse.sqlite"), path.join(dir, "b"));
    for (const t of ["oauth_clients", "oauth_codes", "oauth_tokens", "oauth_consents"]) {
      expect((r.db.prepare(`SELECT COUNT(*) c FROM ${t}`).get() as { c: number }).c).toBe(0);
    }
    r.db.close();
  });
});
