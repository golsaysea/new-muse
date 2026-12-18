import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { opaque, pkceChallenge } from "../src/shared/api/oauth";
import { freePort } from "../src/main/api/tunnel";
import { makeApi, type ApiRig } from "./apiHelpers";
import { makeHarness, type Harness } from "./helpers";

// Build 4.0 AC-OAU-01 (E) — a real Chromium against the app's own consent page (developer E2E; skipped unless
// MUSE_REAL_CHROMIUM=1, needs Python Playwright). The "legacy" run re-serves the page with the header the app used
// to send and must reproduce the owner's 403; the "fixed" run uses the headers as served and must end at the
// connecting app's redirect URI with a code — which also proves the hop is not blocked by the form's own
// `form-action 'self'` policy, the second fault this check found behind the first.
//   MUSE_REAL_CHROMIUM=1 npx vitest run test/oauth-chromium-real.test.ts

const RUN = process.env.MUSE_REAL_CHROMIUM === "1";
let h: Harness;
let rig: ApiRig | null = null;
let cbServer: http.Server | null = null;
afterAll(async () => {
  await rig?.close();
  cbServer?.close();
  if (h) {
    await h.coord.stop();
    h.close();
  }
});

interface Out {
  origin: string | null;
  final: string;
  /** Browser console lines (a blocked navigation or a refused request shows up here). */
  console: string[];
}

function drive(url: string, mode: "fixed" | "legacy", pairing: () => string): Promise<Out> {
  return new Promise((resolve, reject) => {
    const py = spawn("python3", [path.join(__dirname, "..", "e2e", "oauth_consent_chromium.py"), url, mode], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    py.stdout.on("data", (d: Buffer) => {
      out += d.toString();
      if (out.includes("READY\n") && !py.stdin.writableEnded) py.stdin.end(`${pairing()}\n`);
    });
    py.stderr.on("data", (d: Buffer) => (err += d.toString()));
    py.on("close", (code) => {
      const line = out.split("\n").find((l) => l.startsWith("{"));
      if (code !== 0 || !line) return reject(new Error(`chromium run failed (${code}): ${err.slice(-1500)}`));
      resolve(JSON.parse(line) as Out);
    });
  });
}

describe.skipIf(!RUN)("AC-OAU-01 — real Chromium on the consent page", () => {
  it(
    "the old header reproduces 403 origin_forbidden; the served header ends at the app's redirect with a code",
    async () => {
      h = makeHarness();
      rig = await makeApi(h);
      const cbPort = await freePort();
      const hits: string[] = [];
      cbServer = http.createServer((req, res) => {
        if ((req.url ?? "").startsWith("/cb?")) hits.push(req.url!); // not the tab's own /favicon.ico
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("connected");
      });
      await new Promise<void>((r) => cbServer!.listen(cbPort, "127.0.0.1", r));
      const cb = `http://127.0.0.1:${cbPort}/cb`;
      const reg = await rig.req("POST", "/oauth/register", { json: { client_name: "Chromium check", redirect_uris: [cb], scope: "read" } });
      expect(reg.status).toBe(201);
      const authorizeUrl = (state: string) =>
        `${rig!.base}/oauth/authorize?${new URLSearchParams({
          response_type: "code", client_id: reg.json.client_id, redirect_uri: cb, scope: "read", state,
          code_challenge: pkceChallenge(opaque(32), "S256")!, code_challenge_method: "S256",
        })}`;
      const newest = () => rig!.api.oauth.pending().at(-1)!.pairing;

      /** What the app answered to the newest form POST, from its own request log. */
      // (A refusal at the origin gate is logged before the route is known, so the newest POST is taken as is.)
      const lastPost = () => rig!.api.requestLog(20).find((r) => r.method === "POST")!;

      const legacy = await drive(authorizeUrl("legacy"), "legacy", newest);
      console.log("legacy", JSON.stringify(legacy), JSON.stringify({ status: lastPost().status, code: lastPost().code }));
      expect(legacy.origin).toBe("null");
      expect(lastPost().status).toBe(403);
      expect(lastPost().code).toBe("origin_forbidden");
      expect(hits).toHaveLength(0);

      const fixed = await drive(authorizeUrl("fixed"), "fixed", newest);
      console.log("fixed", JSON.stringify({ ...fixed, final: fixed.final.replace(/code=[^&]+/, "code=…") }), JSON.stringify({ status: lastPost().status, code: lastPost().code }));
      expect(fixed.origin).toBe(rig.base);
      expect(lastPost().status).toBe(200); // the return page — never a 302 (form-action would block the hop)
      expect(fixed.console).toEqual([]);
      const final = new URL(fixed.final);
      expect(final.origin + final.pathname).toBe(cb);
      expect(final.searchParams.get("state")).toBe("fixed");
      expect(final.searchParams.get("code")).toHaveLength(43);
      expect(hits).toHaveLength(1);
    },
    120_000,
  );
});
