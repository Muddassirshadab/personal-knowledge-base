import { scrypt, timingSafeEqual } from "node:crypto";

const attempts: number[] = [];
const windowMs = 5 * 60_000;
const limit = 8;
let running = false;

export function acquireLoginSlot(now = Date.now()): (() => void) | null {
  while (attempts[0] !== undefined && attempts[0] <= now - windowMs) attempts.shift();
  if (running || attempts.length >= limit) return null;
  attempts.push(now);
  running = true;
  return () => { running = false; };
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  const [, salt, verifier] = hash.split(":");
  if (!salt || !verifier || Buffer.byteLength(password) < 1 || Buffer.byteLength(password) > 1024) return Promise.resolve(false);
  return new Promise((resolve, reject) => {
    scrypt(password, Buffer.from(salt, "hex"), 32, { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) return reject(error);
      const expected = Buffer.from(verifier, "hex");
      resolve(expected.length === key.length && timingSafeEqual(key, expected));
    });
  });
}

export async function readLoginForm(request: Request): Promise<URLSearchParams | null> {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/x-www-form-urlencoded") return null;
  const maxBytes = 4096;
  if (Number(request.headers.get("content-length")) > maxBytes || !request.body) return null;
  const reader = request.body.getReader();
  try {
    const body = new Uint8Array(maxBytes);
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return new URLSearchParams(new TextDecoder().decode(body.subarray(0, size)));
      if (size + value.byteLength > maxBytes) {
        await reader.cancel();
        return null;
      }
      body.set(value, size);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}
