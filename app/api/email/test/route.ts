import { ApiError, json, withUser } from "@/lib/api";
import { writeAudit } from "@/lib/database/audit";
import { prisma } from "@/lib/database/prisma";
import { classifyGmailError } from "@/lib/email/errors";
import { getEmailProvider, newMessageId } from "@/lib/email/provider";
import { getEnv } from "@/lib/env";
import { SCOPES } from "@/lib/google/oauth";

/** Sends one message to the signed-in user's own address, to prove the sending setup works. */
export const POST = withUser(async ({ user, ip }) => {
  let connectionId: string | null = null;
  if (getEnv().EMAIL_PROVIDER === "gmail") {
    const conns = await prisma.googleConnection.findMany({ where: { userId: user.id, status: "ACTIVE" }, orderBy: { createdAt: "asc" } });
    const sender = conns.find((c) => SCOPES.gmailSend.every((s) => c.scopes.includes(s)));
    if (!sender) throw new ApiError(409, "Connect Gmail first.");
    connectionId = sender.id;
  }
  try {
    const provider = await getEmailProvider({ userId: user.id, connectionId, fallbackSender: user.email });
    const result = await provider.send({ to: user.email, subject: "AETHER test email", bodyText: "This is a test message from AETHER. If you can read it, sending works.", messageId: newMessageId(provider.senderEmail) });
    await writeAudit({ userId: user.id, action: "email.test_sent", metadata: { provider: result.provider }, ip });
    return json({ provider: result.provider, to: user.email, delivered: result.provider === "gmail" });
  } catch (err) {
    const e = classifyGmailError(err);
    throw new ApiError(e.kind === "AUTH" ? 409 : e.kind === "QUOTA" ? 429 : 502, e.message);
  }
}, { limit: 3 });
