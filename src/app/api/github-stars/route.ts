import { NextResponse } from "next/server";

// Cache the star count server-side so visitors never hit GitHub's
// unauthenticated rate limit (60 req/hr per IP). Refreshed hourly.
export const revalidate = 3600;

const REPO = "madebyshaurya/SpendSmart";

export async function GET() {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}`, {
      headers: { Accept: "application/vnd.github+json" },
      next: { revalidate: 3600 },
    });

    if (!res.ok) {
      return NextResponse.json({ stars: null });
    }

    const data = await res.json();
    const stars =
      typeof data?.stargazers_count === "number" ? data.stargazers_count : null;

    return NextResponse.json({ stars });
  } catch {
    return NextResponse.json({ stars: null });
  }
}
