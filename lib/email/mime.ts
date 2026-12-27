/** Builds an RFC 2822 plain-text message for the Gmail API (`raw`, base64url). Rejects header injection. */

const NO_NEWLINE = /[\r\n\0]/;
export class MimeError extends Error {}

function header(name: string, value: string): string {
  if (NO_NEWLINE.test(value) || NO_NEWLINE.test(name)) throw new MimeError(`Invalid characters in header "${name}"`);
  return `${name}: ${value}`;
}

/** Encodes a header value as RFC 2047 encoded-words (UTF-8, base64) when it is not plain ASCII. */
export function encodeHeaderValue(value: string): string {
  if (NO_NEWLINE.test(value)) throw new MimeError("Invalid characters in header value");
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  const words: string[] = [];
  let chunk = "";
  for (const ch of value) {
    if (Buffer.byteLength(chunk + ch, "utf8") > 42) { words.push(chunk); chunk = ""; }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, "utf8").toString("base64")}?=`).join(" ");
}

const ADDRESS = /^[^\s@<>,;"()]+@[^\s@<>,;"()]+\.[^\s@<>,;"()]{2,}$/;
export function assertAddress(addr: string, label: string) {
  if (!ADDRESS.test(addr) || addr.length > 254) throw new MimeError(`${label} is not a valid email address`);
}

export type RawMessage = { from: string; to: string; subject: string; bodyText: string; messageId: string; date?: Date; extraHeaders?: Record<string, string> };

export function buildMessage(m: RawMessage): string {
  assertAddress(m.from, "Sender");
  assertAddress(m.to, "Recipient");
  if (!/^<[^<>\s@]+@[^<>\s@]+>$/.test(m.messageId)) throw new MimeError("Invalid Message-ID");
  const lines = [
    header("From", m.from),
    header("To", m.to),
    header("Subject", encodeHeaderValue(m.subject)),
    header("Date", (m.date ?? new Date()).toUTCString().replace("GMT", "+0000")),
    header("Message-ID", m.messageId),
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    ...Object.entries(m.extraHeaders ?? {}).map(([k, v]) => header(k, v)),
  ];
  const body = Buffer.from(m.bodyText.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64").replace(/(.{76})/g, "$1\r\n");
  return `${lines.join("\r\n")}\r\n\r\n${body}`;
}

export const toBase64Url = (s: string) => Buffer.from(s, "utf8").toString("base64url");
export const buildRaw = (m: RawMessage) => toBase64Url(buildMessage(m));
