import { randomUUID } from "node:crypto";
import { EmailSendError } from "@/lib/email/errors";
import { getEnv } from "@/lib/env";
import { createGmailProvider } from "@/lib/email/gmail";
import { createMockProvider } from "@/lib/email/mock";

export type SendInput = {
  to: string;
  subject: string;
  bodyText: string;
  /** Pre-generated RFC Message-ID, stored before sending so retries and reconciliation use the same one. */
  messageId: string;
  extraHeaders?: Record<string, string>;
};
export type SendResult = { messageId: string; threadId: string | null; provider: "gmail" | "mock" };

export interface EmailProvider {
  readonly name: "gmail" | "mock";
  /** The address mail is sent from. */
  readonly senderEmail: string;
  send(input: SendInput): Promise<SendResult>;
}

export const newMessageId = (senderEmail: string) => `<${randomUUID()}@${senderEmail.split("@")[1] ?? "aether.local"}>`;

/** Chooses the provider from EMAIL_PROVIDER. `mock` never contacts Gmail. */
export async function getEmailProvider(args: { userId: string; connectionId: string | null; fallbackSender: string }): Promise<EmailProvider> {
  if (getEnv().EMAIL_PROVIDER === "gmail") {
    if (!args.connectionId) throw new EmailSendError("PERMANENT", "No Gmail account is selected for this campaign.");
    return createGmailProvider({ userId: args.userId, connectionId: args.connectionId });
  }
  return createMockProvider({ senderEmail: args.fallbackSender });
}
