import { Redis } from "@upstash/redis";
import { NextResponse } from "next/server";
import {
  checkGuestbook,
  MESSAGE_MAX,
  NAME_MAX,
} from "@/lib/guestbook-filter";

const redis = new Redis({
  url: process.env.KV_REST_API_URL!,
  token: process.env.KV_REST_API_TOKEN!,
});

const HASH_KEY = "guestbook:entries";
const RATE_KEY_PREFIX = "guestbook:rate:";
const MIN_POST_INTERVAL_MS = 30_000;
const MAX_SIGNATURE_BYTES = 250_000;

interface GuestbookEntry {
  id: string;
  name?: string;
  message: string;
  createdAt: string;
  signature?: string;
  signatureText?: string;
}

// Prefer headers the platform controls. `x-vercel-forwarded-for` and
// `x-real-ip` are set by Vercel's edge and strip any client-supplied value,
// so they can't be spoofed to dodge the rate limit. `x-forwarded-for` is a
// last-resort (local dev) fallback and is client-forgeable, so it's lowest.
function getClientIp(req: Request): string {
  const vercel = req.headers.get("x-vercel-forwarded-for");
  if (vercel) return vercel.split(",")[0].trim();

  const realIp = req.headers.get("x-real-ip");
  if (realIp) return realIp.trim();

  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();

  return "unknown";
}

async function readEntries(): Promise<GuestbookEntry[]> {
  const data = await redis.hgetall<Record<string, GuestbookEntry>>(HASH_KEY);
  if (!data) return [];

  return Object.values(data).sort(
    (a, b) =>
      new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

export async function GET() {
  try {
    const entries = await readEntries();
    return NextResponse.json(entries);
  } catch (error) {
    console.error("Guestbook GET failed", error);
    return NextResponse.json(
      { error: "Couldn't load guestbook right now." },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const { message, name, signature, signatureText } = await req.json();

    if (typeof message !== "string") {
      return NextResponse.json({ error: "Message required" }, { status: 400 });
    }
    const safeName = typeof name === "string" ? name : "";
    if (signatureText !== undefined && typeof signatureText !== "string") {
      return NextResponse.json(
        { error: "Invalid signature text" },
        { status: 400 }
      );
    }
    const safeSignatureText = typeof signatureText === "string" ? signatureText : "";

    // Same gate the client runs (message + name + typed signature), as a
    // server-side backstop. The typed signature renders on the card, so it
    // must pass the profanity/length filter too.
    if (checkGuestbook(message, safeName, safeSignatureText)) {
      return NextResponse.json(
        { error: "That note can't be posted." },
        { status: 400 }
      );
    }

    if (
      signature !== undefined &&
      (typeof signature !== "string" ||
        !/^data:image\/[a-zA-Z0-9.+-]+;base64,/.test(signature) ||
        signature.length > MAX_SIGNATURE_BYTES)
    ) {
      return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
    }

    // Rate limit by IP since there are no accounts. SET ... NX PX is atomic,
    // so concurrent requests can't both read "no recent post" and slip through
    // (the TOCTOU a separate get()+set() would allow). null = key already set.
    const rateKey = `${RATE_KEY_PREFIX}${getClientIp(req)}`;
    const acquired = await redis.set(rateKey, Date.now(), {
      nx: true,
      px: MIN_POST_INTERVAL_MS,
    });
    if (acquired === null) {
      return NextResponse.json(
        { error: "Please wait a bit before posting again." },
        { status: 429 }
      );
    }

    const entry: GuestbookEntry = {
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name: safeName.trim().slice(0, NAME_MAX) || undefined,
      message: message.trim().slice(0, MESSAGE_MAX),
      createdAt: new Date().toISOString(),
      signature: typeof signature === "string" ? signature : undefined,
      signatureText:
        typeof signatureText === "string" && signatureText.trim().length > 0
          ? signatureText.trim()
          : undefined,
    };

    await redis.hset(HASH_KEY, { [entry.id]: entry });

    return NextResponse.json(entry, { status: 201 });
  } catch (error) {
    console.error("Guestbook POST failed", error);
    return NextResponse.json(
      { error: "Couldn't post note right now." },
      { status: 500 }
    );
  }
}
