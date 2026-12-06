import { NextResponse } from "next/server";
import { authResponseHeaders, mintSession, passesOriginCheck, readAuthConfig, safeReturnPath, sessionCookie } from "@/lib/app-auth";
import { acquireLoginSlot, readLoginForm, verifyPassword } from "@/lib/app-auth-password";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const config = readAuthConfig();
  if (config.kind !== "enabled") return new NextResponse(null, { status: 404, headers: authResponseHeaders });
  if (!passesOriginCheck(request.method, request.headers.get("origin"), config)) {
    return new NextResponse(null, { status: 403, headers: authResponseHeaders });
  }
  const form = await readLoginForm(request);
  if (!form || form.getAll("password").length !== 1) {
    return new NextResponse("Invalid sign-in form.", { status: 400, headers: authResponseHeaders });
  }
  const release = acquireLoginSlot();
  if (!release) return new NextResponse("Too many sign-in attempts. Try again shortly.", {
    status: 429, headers: { ...authResponseHeaders, "Retry-After": "300" },
  });
  try {
    const next = safeReturnPath(form.get("next"));
    if (!await verifyPassword(form.get("password") ?? "", config.passwordHash)) {
      const login = new URL("/login", config.origin);
      login.searchParams.set("error", "1");
      login.searchParams.set("next", next);
      return NextResponse.redirect(login, { status: 303, headers: authResponseHeaders });
    }

    const response = NextResponse.redirect(new URL(next, config.origin), { status: 303, headers: authResponseHeaders });
    response.cookies.set(config.cookieName, await mintSession(config), sessionCookie(config));
    return response;
  } finally {
    release();
  }
}
