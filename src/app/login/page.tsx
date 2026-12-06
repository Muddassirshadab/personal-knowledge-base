import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { readAuthConfig, safeReturnPath, validSession } from "@/lib/app-auth";

export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: {
  searchParams: Promise<{ next?: string | string[]; error?: string | string[] }>;
}) {
  const config = readAuthConfig();
  if (config.kind !== "enabled") redirect("/");
  const { next, error } = await searchParams;
  const destination = safeReturnPath(typeof next === "string" ? next : null);
  const signedIn = await validSession(config, (await cookies()).get(config.cookieName)?.value);
  return (
    <main className="mx-auto flex min-h-svh max-w-lg items-center p-5 sm:p-8">
      <section className="w-full space-y-6 rounded-2xl border bg-card p-6 text-card-foreground shadow-sm sm:p-8">
        <header>
          <p className="text-xs font-semibold tracking-widest text-muted-foreground uppercase">Personal knowledge base</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight">{signedIn ? "You're signed in" : "Sign in to PKB"}</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {signedIn ? "Continue to your workspace, or sign out of this browser." : "Enter your owner password to open this workspace."}
          </p>
        </header>
        {signedIn ? (
          <div className="flex flex-wrap items-center gap-4">
            <Link href={destination} className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">Continue to workspace</Link>
            <form method="post" action="/api/auth/logout">
              <button className="rounded-md border px-4 py-2 text-sm font-medium" type="submit">Sign out</button>
            </form>
          </div>
        ) : (
          <form method="post" action="/api/auth/login" className="space-y-3">
            <input type="hidden" name="next" value={destination} />
            <label htmlFor="password" className="block text-sm font-medium">Owner password</label>
            <input id="password" name="password" type="password" autoComplete="current-password" required maxLength={1024}
              className="w-full rounded-md border border-input bg-background px-3 py-2 focus-visible:outline-2 focus-visible:outline-ring" />
            {error === "1" && <p role="alert" className="text-sm text-destructive">Incorrect password. Try again.</p>}
            <button type="submit" className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">Sign in</button>
          </form>
        )}
      </section>
    </main>
  );
}
