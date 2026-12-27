import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Logo } from "@/components/brand";
import { unsubscribeEmail, verifyUnsubscribeToken } from "@/lib/email/unsubscribe";
import { rateLimit } from "@/lib/security/rate-limit";

export const metadata: Metadata = { title: "Unsubscribe", robots: { index: false } };
export const dynamic = "force-dynamic";

/** Opening the link only shows a button. The unsubscribe happens on POST, so mail scanners that prefetch links cannot unsubscribe people by accident. */
export default async function UnsubscribePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ done?: string }> }) {
  const { token } = await params;
  const { done } = await searchParams;
  const parsed = verifyUnsubscribeToken(token);

  async function confirm() {
    "use server";
    const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
    if (!(await rateLimit(`unsub-page:${ip}`, 30, 60)).allowed) return;
    const p = verifyUnsubscribeToken(token);
    if (p) await unsubscribeEmail(p.userId, p.email);
    redirect(`/unsubscribe/${token}?done=1`);
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6 px-4 py-10">
      <Logo variant="compact" height={34} />
      <div className="card w-full max-w-sm p-6 text-[13px]">
        <h1 className="page-title">Unsubscribe</h1>
        {!parsed ? (
          <p className="mt-3 text-danger">This unsubscribe link is not valid.</p>
        ) : done ? (
          <p className="mt-3 text-ink">You have been unsubscribed. You will not receive further emails from this sender.</p>
        ) : (
          <>
            <p className="mt-3 text-muted">Stop all emails from this sender to <span className="font-semibold text-ink">{parsed.email}</span>?</p>
            <form action={confirm} className="mt-5">
              <button type="submit" className="btn btn-primary !h-10 w-full !text-[14px]">Unsubscribe</button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
