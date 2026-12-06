import { NextRequest, NextResponse } from "next/server";
import { authResponseHeaders, passesOriginCheck, readAuthConfig, safeReturnPath, validSession } from "@/lib/app-auth";

export async function middleware(request: NextRequest) {
  const config = readAuthConfig();
  if (config.kind === "disabled") return NextResponse.next();
  if (config.kind !== "enabled") {
    return new NextResponse("PKB authentication is not configured correctly.", { status: 503, headers: authResponseHeaders });
  }

  const pathname = request.nextUrl.pathname;
  const safeRead = request.method === "GET" || request.method === "HEAD";
  if (safeRead && pathname.startsWith("/_next/static/") && !/(?:[\\]|%2f|%5c|%25|(?:^|\/)\.{1,2}(?:\/|$))/i.test(pathname)) {
    return NextResponse.next();
  }

  if (!passesOriginCheck(request.method, request.headers.get("origin"), config)) {
    return NextResponse.json({ error: "Request origin not allowed." }, { status: 403, headers: authResponseHeaders });
  }

  const openRoute = (safeRead && pathname === "/login") || (request.method === "POST" && pathname === "/api/auth/login");
  const authenticated = !openRoute && await validSession(config, request.cookies.get(config.cookieName)?.value);
  if (openRoute || authenticated) {
    const response = NextResponse.next();
    for (const [name, value] of Object.entries(authResponseHeaders)) response.headers.set(name, value);
    return response;
  }

  if (pathname === "/api" || pathname.startsWith("/api/") || !safeRead) {
    return NextResponse.json({ error: "Sign in required." }, { status: 401, headers: authResponseHeaders });
  }

  const login = new URL("/login", config.origin);
  login.searchParams.set("next", safeReturnPath(pathname + request.nextUrl.search));
  return NextResponse.redirect(login, { status: 307, headers: authResponseHeaders });
}
