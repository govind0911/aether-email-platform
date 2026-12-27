import { NextResponse } from "next/server";
import { unsubscribeEmail, verifyUnsubscribeToken } from "@/lib/email/unsubscribe";
import { clientIp, rateLimit } from "@/lib/security/rate-limit";

/** One-click unsubscribe (RFC 8058): mail clients POST here. No login, authorised by the signed token. */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const rl = await rateLimit(`unsub:${clientIp(req)}`, 30, 60);
  if (!rl.allowed) return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  const parsed = verifyUnsubscribeToken((await params).token);
  if (!parsed) return NextResponse.json({ error: "Invalid unsubscribe link" }, { status: 400 });
  await unsubscribeEmail(parsed.userId, parsed.email);
  return NextResponse.json({ unsubscribed: true });
}
