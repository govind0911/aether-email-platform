import { randomUUID } from "node:crypto";
import { EmailSendError } from "@/lib/email/errors";
import type { EmailProvider, SendInput } from "@/lib/email/provider";

/**
 * Development and test provider. Nothing leaves the process.
 * `fail` lets tests script errors; `sent` records what would have been sent.
 */
export function createMockProvider(opts: { senderEmail: string; fail?: (input: SendInput, n: number) => EmailSendError | null }) {
  const sent: SendInput[] = [];
  let calls = 0;
  const provider: EmailProvider & { sent: SendInput[]; calls: () => number } = {
    name: "mock",
    senderEmail: opts.senderEmail,
    sent,
    calls: () => calls,
    async send(input) {
      calls += 1;
      const failure = opts.fail?.(input, calls);
      if (failure) throw failure;
      sent.push(input);
      return { messageId: `mock-${randomUUID()}`, threadId: `mock-thread-${randomUUID()}`, provider: "mock" };
    },
  };
  return provider;
}
