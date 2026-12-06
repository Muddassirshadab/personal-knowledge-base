import { NextResponse } from "next/server";
import { authResponseHeaders, passesOriginCheck, readAuthConfig, sessionCookie } from "@/lib/app-auth";

export async function POST(request: Request) {
  const config = readAuthConfig();
  if (config.kind !== "enabled") return new NextResponse(null, { status: 404, headers: authResponseHeaders });
  if (!passesOriginCheck(request.method, request.headers.get("origin"), config)) {
    return new NextResponse(null, { status: 403, headers: authResponseHeaders });
  }
  const result = NextResponse.redirect(new URL("/login", config.origin), { status: 303, headers: authResponseHeaders });
  result.cookies.set(config.cookieName, "", sessionCookie(config, 0));
  return result;
}
