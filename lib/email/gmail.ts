import { google } from "googleapis";
import { getRefreshToken } from "@/lib/database/connections";
import { prisma } from "@/lib/database/prisma";
import { getEnv } from "@/lib/env";
import { buildRaw, MimeError } from "@/lib/email/mime";
import { EmailSendError, classifyGmailError } from "@/lib/email/errors";
import type { EmailProvider } from "@/lib/email/provider";
import { SCOPES } from "@/lib/google/oauth";

/** Sends through the official Gmail API using the user's own (encrypted at rest) refresh token. No browser automation. */
export async function createGmailProvider(args: { userId: string; connectionId: string }): Promise<EmailProvider> {
  const conn = await prisma.googleConnection.findFirst({ where: { id: args.connectionId, userId: args.userId }, select: { email: true, scopes: true, status: true } });
  if (!conn) throw new EmailSendError("PERMANENT", "Gmail connection not found.");
  if (!SCOPES.gmailSend.every((s) => conn.scopes.includes(s))) throw new EmailSendError("AUTH", "Gmail sending permission is missing. Reconnect Gmail and allow sending.");
  if (conn.status !== "ACTIVE") throw new EmailSendError("AUTH", "The Gmail connection needs to be reconnected.");
  const refreshToken = await getRefreshToken(args.userId, args.connectionId);
  if (!refreshToken) throw new EmailSendError("AUTH", "Gmail connection not found.");

  const env = getEnv();
  const auth = new google.auth.OAuth2(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET);
  auth.setCredentials({ refresh_token: refreshToken });
  const gmail = google.gmail({ version: "v1", auth });

  return {
    name: "gmail",
    senderEmail: conn.email,
    async send(input) {
      let raw: string;
      try {
        raw = buildRaw({ from: conn.email, to: input.to, subject: input.subject, bodyText: input.bodyText, messageId: input.messageId, extraHeaders: input.extraHeaders });
      } catch (err) {
        if (err instanceof MimeError) throw new EmailSendError("PERMANENT", err.message);
        throw err;
      }
      try {
        const res = await gmail.users.messages.send({ userId: "me", requestBody: { raw } }, { timeout: 60_000 });
        if (!res.data.id) throw new EmailSendError("TEMPORARY", "Gmail did not return a message id.");
        return { messageId: res.data.id, threadId: res.data.threadId ?? null, provider: "gmail" };
      } catch (err) {
        throw classifyGmailError(err);
      }
    },
  };
}
