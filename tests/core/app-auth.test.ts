import assert from "node:assert/strict";
import { scryptSync } from "node:crypto";
import { test, type TestContext } from "node:test";
import { NextRequest } from "next/server";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { mintSession, passesOriginCheck, readAuthConfig, safeReturnPath, sessionCookie, validSession } from "@/lib/app-auth";
import { acquireLoginSlot, readLoginForm, verifyPassword } from "@/lib/app-auth-password";
import { middleware } from "@/middleware";

const origin = "https://pkb.example.test";
const testPassword = "synthetic-test-password";
const salt = "ccca7e23f8d905cf4eec78a874605f9a";
const passwordHash = `scrypt:${salt}:${scryptSync(testPassword, Buffer.from(salt, "hex"), 32, {
  N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024,
}).toString("hex")}`;
const enabledEnv = {
  PKB_REQUIRE_AUTH: "1",
  PKB_PUBLIC_ORIGIN: origin,
  PKB_AUTH_PASSWORD_HASH: passwordHash,
  PKB_AUTH_SESSION_SECRET: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
};

function testEnv(t: TestContext, values: Record<string, string>) {
  for (const [key, value] of Object.entries(values)) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
}

test("auth is off by default and fails closed on missing or unsafe configuration", () => {
  assert.equal(readAuthConfig({}).kind, "disabled");
  assert.equal(readAuthConfig({ PKB_REQUIRE_AUTH: "0" }).kind, "disabled");
  for (const broken of [
    { PKB_REQUIRE_AUTH: "yes" },
    { PKB_REQUIRE_AUTH: " " },
    { PKB_AUTH_SESSION_SECRET: "short" },
    { PKB_AUTH_SESSION_SECRET: "a".repeat(64) },
    { PKB_AUTH_PASSWORD_HASH: "plaintext" },
    { PKB_PUBLIC_ORIGIN: "https://pkb.example.test/subpath" },
    { PKB_PUBLIC_ORIGIN: "https://user:pass@pkb.example.test" },
    { PKB_PUBLIC_ORIGIN: "http://pkb.example.test", PKB_AUTH_ALLOW_INSECURE_LOOPBACK: "1" },
    { PKB_PUBLIC_ORIGIN: "http://localhost:3000" },
  ]) assert.equal(readAuthConfig({ ...enabledEnv, ...broken }).kind, "invalid");
  const loopback = readAuthConfig({ ...enabledEnv, PKB_PUBLIC_ORIGIN: "http://localhost:3000", PKB_AUTH_ALLOW_INSECURE_LOOPBACK: "1" });
  assert.equal(loopback.kind, "enabled");
  if (loopback.kind !== "enabled") throw new Error("Expected test loopback configuration");
  assert.equal(loopback.cookieName, "pkb_session_dev");
  assert.equal(sessionCookie(loopback).secure, false);
});

test("signed sessions expire, reject edits, and revoke on origin or password-hash changes", async () => {
  const config = readAuthConfig(enabledEnv);
  if (config.kind !== "enabled") throw new Error("Expected auth config");
  const token = await mintSession(config, 1700000000);
  assert.equal(await validSession(config, token, 1700000001), true);
  assert.equal(await validSession(config, token, 1700028800), false);
  assert.equal(await validSession(config, token, 1699999999), false);
  assert.equal(await validSession(config, token.replace(/\.1700028800\./, ".1700028799."), 1700000001), false);
  assert.equal(await validSession(config, token + "a", 1700000001), false);
  assert.equal(await validSession(config, undefined, 1700000001), false);
  assert.equal(await validSession({ ...config, origin: "https://elsewhere.test" }, token, 1700000001), false);
  assert.equal(await validSession({ ...config, passwordHash: passwordHash + "0" }, token, 1700000001), false);
  assert.equal(await verifyPassword(testPassword, passwordHash), true);
  assert.equal(await verifyPassword("not-the-password", passwordHash), false);
  assert.deepEqual(sessionCookie(config), { httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge: 28800 });
});

test("redirects only to app-local paths and requires exact Origin for mutations", () => {
  for (const unsafe of [
    "https://elsewhere.test", "//elsewhere.test", "/\\elsewhere.test", "/%2felsewhere.test",
    "/%5celsewhere.test", "/%00", "/login?next=/", "/api/config", "/a/../login", "/%not",
  ]) assert.equal(safeReturnPath(unsafe), "/");
  assert.equal(safeReturnPath("/notes/Quarter%201.md?tag=work#heading"), "/notes/Quarter%201.md?tag=work");
  const config = readAuthConfig(enabledEnv);
  if (config.kind !== "enabled") throw new Error("Expected auth config");
  assert.equal(passesOriginCheck("GET", null, config), true);
  assert.equal(passesOriginCheck("POST", origin, config), true);
  assert.equal(passesOriginCheck("PATCH", origin + ".elsewhere.test", config), false);
  assert.equal(passesOriginCheck("DELETE", null, config), false);
});

test("middleware protects reads and mutations and uses the configured canonical host", async (t) => {
  testEnv(t, enabledEnv);
  const denied = await middleware(new NextRequest("https://attacker.test/notes/private.md", {
    headers: { "x-forwarded-host": "ignore.test", "x-forwarded-proto": "http" },
  }));
  assert.equal(denied.status, 307);
  assert.equal(denied.headers.get("location"), origin + "/login?next=%2Fnotes%2Fprivate.md");
  assert.equal(denied.headers.get("cache-control"), "private, no-store");
  for (const path of ["/api/notes", "/api/config", "/api/graph/excerpt", "/api/tree", "/api/fs/ls"]) {
    assert.equal((await middleware(new NextRequest(origin + path))).status, 401);
  }
  for (const path of ["/api/notes", "/api/auth/login", "/api/auth/logout"]) {
    const response = await middleware(new NextRequest(origin + path, {
      method: "POST", headers: { origin: "https://cross-site.test" },
    }));
    assert.equal(response.status, 403);
  }
  assert.equal((await middleware(new NextRequest(origin + "/login"))).headers.get("x-middleware-next"), "1");
  assert.equal((await middleware(new NextRequest(origin + "/_next/static/chunks/runtime.js"))).headers.get("x-middleware-next"), "1");
});

test("login issues a Secure cookie, valid sessions unlock routes, logout clears the browser cookie", async (t) => {
  testEnv(t, enabledEnv);
  const loginRequest = (password: string, next: string, from = origin) => new Request(origin + "/api/auth/login", {
    method: "POST",
    headers: { origin: from },
    body: new URLSearchParams({ password, next }),
  });
  const rejected = await login(loginRequest(testPassword, "/", "https://cross-site.test"));
  assert.equal(rejected.status, 403);
  assert.equal(rejected.headers.get("set-cookie"), null);
  const wrong = await login(loginRequest("bad", "/graph"));
  assert.equal(wrong.headers.get("location"), origin + "/login?error=1&next=%2Fgraph");
  assert.equal(wrong.headers.get("set-cookie"), null);
  const signedIn = await login(loginRequest(testPassword, "//cross-site.test"));
  assert.equal(signedIn.status, 303);
  assert.equal(signedIn.headers.get("location"), origin + "/");
  const cookieHeader = signedIn.headers.get("set-cookie") ?? "";
  assert.match(cookieHeader, /^__Host-pkb_session=[^;]+; Path=\/; Expires=.*; Max-Age=28800; Secure; HttpOnly; SameSite=strict$/i);
  const cookie = cookieHeader.split(";")[0];
  const allowed = await middleware(new NextRequest(origin + "/api/notes", { headers: { cookie } }));
  assert.equal(allowed.headers.get("x-middleware-next"), "1");
  const tampered = await middleware(new NextRequest(origin + "/api/notes", { headers: { cookie: cookie + "a" } }));
  assert.equal(tampered.status, 401);
  const write = await middleware(new NextRequest(origin + "/api/notes", { method: "POST", headers: { cookie, origin } }));
  assert.equal(write.headers.get("x-middleware-next"), "1");
  const blockedWrite = await middleware(new NextRequest(origin + "/api/notes", { method: "POST", headers: { cookie } }));
  assert.equal(blockedWrite.status, 403);
  const signedOut = await logout(new Request(origin + "/api/auth/logout", { method: "POST", headers: { cookie, origin } }));
  assert.equal(signedOut.status, 303);
  assert.match(signedOut.headers.get("set-cookie") ?? "", /^__Host-pkb_session=; .*Max-Age=0; Secure; HttpOnly; SameSite=strict$/i);
});

test("bad enabled configuration returns a 503 instead of exposing the app", async (t) => {
  testEnv(t, { ...enabledEnv, PKB_AUTH_SESSION_SECRET: "" });
  assert.equal((await middleware(new NextRequest(origin + "/"))).status, 503);
  assert.equal((await middleware(new NextRequest(origin + "/api/notes"))).status, 503);
});

test("bounds login form input and limits local concurrent and burst attempts", async () => {
  const body = (password: string) => new Request(origin, {
    method: "POST", body: new URLSearchParams({ password }),
  });
  assert.equal(await readLoginForm(body("x".repeat(4096))), null);
  assert.equal((await readLoginForm(body("a test password")))?.get("password"), "a test password");
  const future = Date.now() + 600_000;
  for (let index = 0; index < 8; index += 1) {
    const release = acquireLoginSlot(future);
    assert.ok(release);
    assert.equal(acquireLoginSlot(future), null);
    release();
  }
  assert.equal(acquireLoginSlot(future), null);
  const release = acquireLoginSlot(future + 300_000);
  assert.ok(release);
  release();
});
