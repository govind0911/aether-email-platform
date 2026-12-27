import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CalendarClock, FileSpreadsheet, ShieldCheck, Sparkles } from "lucide-react";
import { Logo } from "@/components/brand";
import { getCurrentUser } from "@/lib/auth/current-user";
import { getSetupStatus, googleRedirectUri, isGoogleConfigured } from "@/lib/env";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  access_denied: "Google sign-in was cancelled.",
  invalid_state: "The sign-in session expired or was invalid. Try again.",
  login_failed: "Google sign-in failed. Check the server log for details, then try again.",
  rate_limited: "Too many attempts. Wait a minute and try again.",
  not_allowed: "This Google account is not allowed to use this AETHER installation.",
  not_configured: "Google OAuth is not configured on this server.",
};

const POINTS = [
  { icon: FileSpreadsheet, text: "Import contacts straight from a Google Sheet" },
  { icon: Sparkles, text: "Personalize every email with AI, then approve it" },
  { icon: CalendarClock, text: "Send on your schedule, from your own Gmail" },
  { icon: ShieldCheck, text: "Unsubscribes and suppression checked before every send" },
];

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (await getCurrentUser()) redirect("/");
  const { error } = await searchParams;
  const configured = isGoogleConfigured();
  const missing = getSetupStatus().filter((i) => i.required && !i.configured);

  return (
    <div className="grid min-h-screen md:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      <section className="relative hidden flex-col justify-between overflow-hidden bg-accent p-12 text-white md:flex">
        <div className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-white/10 blur-2xl" aria-hidden />
        <div className="pointer-events-none absolute -bottom-32 -left-16 h-80 w-80 rounded-full bg-sky/30 blur-3xl" aria-hidden />
        <Logo variant="full" tone="dark" height={92} />
        <ul className="relative space-y-4">
          {POINTS.map(({ icon: Icon, text }) => (
            <li key={text} className="flex items-center gap-3 text-[15px] text-white/90">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/15"><Icon size={18} strokeWidth={1.9} aria-hidden /></span>
              {text}
            </li>
          ))}
        </ul>
        <p className="relative text-xs text-white/70">Outreach that respects people: approval before sending, one-click unsubscribe, permanent suppression.</p>
      </section>

      <section className="flex items-center justify-center px-5 py-10">
        <div className="w-full max-w-sm">
          <div className="mb-8 md:hidden"><Logo variant="compact" height={40} /></div>
          <h1 className="page-title">Welcome back</h1>
          <p className="mt-1 text-[13px] text-muted">Sign in to manage your contacts, templates and campaigns.</p>

          {error && (
            <p role="alert" className="mt-5 rounded-xl border border-[#f3c6c1] bg-[#fef2f1] px-3.5 py-2.5 text-[13px] text-danger">
              {ERRORS[error] ?? "Sign-in failed."}
            </p>
          )}

          {configured && missing.length === 0 ? (
            <a href="/api/auth/google/login" className="btn btn-primary mt-6 !h-11 w-full !text-[14px]">
              <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden><path fill="#fff" d="M44.5 20H24v8.5h11.8C34.7 33.9 30.1 37 24 37c-7.2 0-13-5.8-13-13s5.8-13 13-13c3.1 0 5.8 1.1 8 2.9l6-6C34.6 5.1 29.6 3 24 3 12.4 3 3 12.4 3 24s9.4 21 21 21c10.5 0 20-7.6 20-21 0-1.3-.2-2.7-.5-4z" /></svg>
              Sign in with Google
            </a>
          ) : (
            <section className="card mt-6 p-4 text-[13px]">
              <h2 className="section-title">Setup required</h2>
              <p className="mt-1 text-xs text-muted">Sign-in is disabled until these environment variables are set on the server:</p>
              <ul className="mt-3 space-y-2">
                {missing.map((m) => (
                  <li key={m.key}>
                    <code>{m.key}</code>
                    <div className="mt-0.5 text-xs text-muted">{m.hint}</div>
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-xs text-muted">
                Register this redirect URI in Google Cloud Console: <code>{googleRedirectUri()}</code>
              </p>
            </section>
          )}
        </div>
      </section>
    </div>
  );
}
