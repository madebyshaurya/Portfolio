import BadWordsNext from "bad-words-next";
import en from "bad-words-next/lib/en";

export const MESSAGE_MAX = 200;
export const NAME_MAX = 32;
export const SIGNATURE_TEXT_MAX = 48;

// Leet-speak variants the default dictionary misses.
const BLOCKED_PATTERNS = [
  /\bn[i1!|l]+g+([ea3@]+|er|a)\b/i,
  /\bf[a4@]+g+\b/i,
];

const badWords = new BadWordsNext({ data: en });

function isProfane(text: string): boolean {
  return (
    badWords.check(text) || BLOCKED_PATTERNS.some((pattern) => pattern.test(text))
  );
}

export type GuestbookIssue =
  | "empty"
  | "too-long"
  | "blocked"
  | "name-too-long"
  | "name-blocked"
  | "signature-too-long"
  | "signature-blocked"
  | null;

/** Field a rejection came from, so the UI knows which input to wiggle. */
export function issueField(
  issue: GuestbookIssue
): "message" | "name" | "signature" | null {
  if (issue === "name-too-long" || issue === "name-blocked") return "name";
  if (issue === "signature-too-long" || issue === "signature-blocked") {
    return "signature";
  }
  if (issue === "empty" || issue === "too-long" || issue === "blocked") {
    return "message";
  }
  return null;
}

export function checkMessage(message: string): GuestbookIssue {
  const text = message.trim();
  if (text.length === 0) return "empty";
  if (text.length > MESSAGE_MAX) return "too-long";
  if (isProfane(text)) return "blocked";
  return null;
}

/** Name is optional — an empty name is fine. */
export function checkName(name: string): GuestbookIssue {
  const text = name.trim();
  if (text.length === 0) return null;
  if (text.length > NAME_MAX) return "name-too-long";
  if (isProfane(text)) return "name-blocked";
  return null;
}

/**
 * Typed signatures render on the card, so they need the same profanity gate
 * as the message. Optional — an empty signature text is fine.
 */
export function checkSignatureText(signatureText: string): GuestbookIssue {
  const text = signatureText.trim();
  if (text.length === 0) return null;
  if (text.length > SIGNATURE_TEXT_MAX) return "signature-too-long";
  if (isProfane(text)) return "signature-blocked";
  return null;
}

/** Server-side gate: first issue found across message + name + signature text. */
export function checkGuestbook(
  message: string,
  name: string,
  signatureText = ""
): GuestbookIssue {
  return (
    checkMessage(message) ?? checkName(name) ?? checkSignatureText(signatureText)
  );
}
