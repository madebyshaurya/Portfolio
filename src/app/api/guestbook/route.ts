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
const SIGNATURE_TEXT_MAX = 48;

interface GuestbookEntry {
  id: string;
  name?: string;
  message: string;
  createdAt: string;
  signature?: string;
  signatureText?: string;
}

function getClientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return req.headers.get("x-real-ip")?.trim() || "unknown";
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

    // Same gate the client runs, as a server-side backstop.
    if (checkGuestbook(message, safeName)) {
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
    if (
      signatureText !== undefined &&
      (typeof signatureText !== "string" ||
        signatureText.trim().length > SIGNATURE_TEXT_MAX)
    ) {
      return NextResponse.json(
        { error: "Invalid signature text" },
        { status: 400 }
      );
    }

    // Rate limit by IP since there are no accounts.
    const rateKey = `${RATE_KEY_PREFIX}${getClientIp(req)}`;
    const recentlyPosted = await redis.get(rateKey);
    if (recentlyPosted) {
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
    await redis.set(rateKey, Date.now(), { px: MIN_POST_INTERVAL_MS });

    return NextResponse.json(entry, { status: 201 });
  } catch (error) {
    console.error("Guestbook POST failed", error);
    return NextResponse.json(
      { error: "Couldn't post note right now." },
      { status: 500 }
    );
  }
}
