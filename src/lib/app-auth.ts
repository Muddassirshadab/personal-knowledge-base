const sessionDuration = 8 * 60 * 60;
const encoder = new TextEncoder();
const hexSecret = /^[a-f0-9]{64}$/;
const verifierPattern = /^scrypt:([a-f0-9]{32}):([a-f0-9]{64})$/;
const noStore = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "DENY",
};

export const authResponseHeaders = noStore;

export interface AuthConfig {
  kind: "enabled";
  origin: string;
  secure: boolean;
  cookieName: string;
  secret: string;
  passwordHash: string;
}

interface AuthEnv {
  PKB_REQUIRE_AUTH?: string;
  PKB_PUBLIC_ORIGIN?: string;
  PKB_AUTH_ALLOW_INSECURE_LOOPBACK?: string;
  PKB_AUTH_SESSION_SECRET?: string;
  PKB_AUTH_PASSWORD_HASH?: string;
}

export function readAuthConfig(env: AuthEnv = {
  PKB_REQUIRE_AUTH: process.env.PKB_REQUIRE_AUTH,
  PKB_PUBLIC_ORIGIN: process.env.PKB_PUBLIC_ORIGIN,
  PKB_AUTH_ALLOW_INSECURE_LOOPBACK: process.env.PKB_AUTH_ALLOW_INSECURE_LOOPBACK,
  PKB_AUTH_SESSION_SECRET: process.env.PKB_AUTH_SESSION_SECRET,
  PKB_AUTH_PASSWORD_HASH: process.env.PKB_AUTH_PASSWORD_HASH,
}): AuthConfig | { kind: "disabled" | "invalid" } {
  const mode = env.PKB_REQUIRE_AUTH;
  if (!mode || mode === "0") return { kind: "disabled" };
  if (mode !== "1") return { kind: "invalid" };
  const secret = env.PKB_AUTH_SESSION_SECRET;
  const passwordHash = env.PKB_AUTH_PASSWORD_HASH;
  if (!secret || !hexSecret.test(secret) || new Set(secret).size < 8 || !passwordHash || !verifierPattern.test(passwordHash)) {
    return { kind: "invalid" };
  }
  try {
    const rawOrigin = env.PKB_PUBLIC_ORIGIN ?? "";
    const url = new URL(rawOrigin);
    if (rawOrigin !== url.origin && rawOrigin !== url.origin + "/") return { kind: "invalid" };
    const secure = url.protocol === "https:";
    // Next middleware normalizes IP loopback hosts to localhost on redirects.
    const insecureLoopback = env.PKB_AUTH_ALLOW_INSECURE_LOOPBACK === "1"
      && url.protocol === "http:" && url.hostname === "localhost";
    if (!secure && !insecureLoopback) return { kind: "invalid" };
    return {
      kind: "enabled", origin: url.origin, secure, secret, passwordHash,
      cookieName: secure ? "__Host-pkb_session" : "pkb_session_dev",
    };
  } catch {
    return { kind: "invalid" };
  }
}

export function sessionCookie(config: AuthConfig, maxAge = sessionDuration) {
  return { httpOnly: true, secure: config.secure, sameSite: "strict" as const, path: "/", maxAge };
}

function encode64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeSignature(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/") + "="), (char) => char.charCodeAt(0));
}

function hmacKey(config: AuthConfig) {
  // Bind tokens to a configured origin and revoke them on password-hash changes.
  const material = encoder.encode(`pkb-session-v1\n${config.secret}\n${config.origin}\n${config.passwordHash}`);
  return crypto.subtle.importKey("raw", material, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function mintSession(config: AuthConfig, now = Math.floor(Date.now() / 1000)): Promise<string> {
  const nonce = encode64(crypto.getRandomValues(new Uint8Array(16)));
  const payload = `v1.${now + sessionDuration}.${nonce}`;
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(config), encoder.encode(payload));
  return `${payload}.${encode64(new Uint8Array(signature))}`;
}

export async function validSession(config: AuthConfig, token: string | undefined, now = Math.floor(Date.now() / 1000)): Promise<boolean> {
  if (!token) return false;
  const match = /^(v1\.(\d{1,12})\.[A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return false;
  const expires = Number(match[2]);
  if (expires <= now || expires > now + sessionDuration) return false;
  try {
    const signature = decodeSignature(match[3]);
    if (encode64(signature) !== match[3]) return false;
    return await crypto.subtle.verify("HMAC", await hmacKey(config), signature, encoder.encode(match[1]));
  } catch {
    return false;
  }
}

export function passesOriginCheck(method: string, origin: string | null, config: AuthConfig): boolean {
  return method === "GET" || method === "HEAD" || method === "OPTIONS" || origin === config.origin;
}

export function safeReturnPath(value: string | undefined | null): string {
  if (!value || value.length > 2_048 || !value.startsWith("/") || value.startsWith("//") || /[\\\u0000-\u0020\u007f]/.test(value)) return "/";
  try {
    const parsed = new URL(value, "https://pkb.local");
    const decoded = decodeURIComponent(parsed.pathname);
    if (parsed.origin !== "https://pkb.local"
      || decoded.startsWith("//")
      || /[\\\u0000-\u001f\u007f]/.test(decoded)
      || /^\/(?:login|api)(?:\/|$)/.test(decoded)) return "/";
    return parsed.pathname + parsed.search;
  } catch {
    return "/";
  }
}
