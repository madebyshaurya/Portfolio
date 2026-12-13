"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { site, socials } from "@/components/story/content";
import { posts } from "@/content/writing";

const onPaper =
  "relative rounded-[2px] text-zinc-500 decoration-zinc-300 underline-offset-4 transition-[color,opacity] duration-200 after:absolute after:-inset-x-2 after:-inset-y-3 after:content-[''] hover:text-zinc-900 hover:underline active:opacity-70 focus-visible:outline-[1.5px] focus-visible:outline-offset-[3px] focus-visible:outline-zinc-900";

const THEME_PAPER = "#ffffff";
const THEME_NIGHT = "#161a24";
const COPY_RESET_MS = 1800;

/**
 * Low-precision NOAA solar elevation (degrees) over the Golden Gate
 * (37.8285 N, 122.4988 W), used only to tell daytime from dusk/night when
 * syncing the mobile browser chrome color. Zero timers, zero WebGL imports.
 */
function sfSunAltitude(ms: number): number {
  const jd = ms / 86_400_000 + 2440587.5;
  const t = (jd - 2451545) / 36525;
  const d2r = Math.PI / 180;
  const r2d = 180 / Math.PI;
  const norm = (deg: number) => ((deg % 360) + 360) % 360;
  const l0 = norm(280.46646 + t * (36000.76983 + t * 0.0003032));
  const m = norm(357.52911 + t * (35999.05029 - 0.0001537 * t));
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const c =
    Math.sin(m * d2r) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * m * d2r) * (0.019993 - 0.000101 * t) +
    Math.sin(3 * m * d2r) * 0.000289;
  const appLong = l0 + c - 0.00569 - 0.00478 * Math.sin((125.04 - 1934.136 * t) * d2r);
  const eps = (23.4393 - 0.013 * t) * d2r;
  const decl = Math.asin(Math.sin(eps) * Math.sin(appLong * d2r));
  const y = Math.tan(eps / 2) ** 2;
  const eqTime =
    4 *
    r2d *
    (y * Math.sin(2 * l0 * d2r) -
      2 * e * Math.sin(m * d2r) +
      4 * e * y * Math.sin(m * d2r) * Math.cos(2 * l0 * d2r) -
      0.5 * y * y * Math.sin(4 * l0 * d2r) -
      1.25 * e * e * Math.sin(2 * m * d2r));
  const d = new Date(ms);
  const utcMin = d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
  const ha = ((utcMin + eqTime + 4 * -122.4988) / 4 - 180) * d2r;
  const lat = 37.8285 * d2r;
  return Math.asin(Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(ha)) * r2d;
}

/** active instant for the page (?at=<ISO> if present, otherwise now) */
function activeInstant(): number {
  try {
    const raw = new URLSearchParams(window.location.search).get("at");
    if (raw) {
      const parsed = Date.parse(raw);
      if (Number.isFinite(parsed)) return parsed;
    }
  } catch {
    /* ignore */
  }
  return Date.now();
}

function setThemeColor(color: string) {
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.appendChild(meta);
  }
  if (meta.content !== color) meta.content = color;
}

/**
 * The end of the page. With a scene, the picture itself, edge to edge and
 * nothing written on it: the page simply ends in the view. Without one (the
 * writing pages, the 404), a quiet row of links.
 */
export function Footer({ scene, children }: { scene?: ReactNode; children?: ReactNode } = {}) {
  const footerRef = useRef<HTMLElement>(null);

  // gently sync <meta name="theme-color"> with the Golden Gate footer at dusk/night,
  // restoring white paper when scrolled back up: zero timers, zero rAF, zero idle CPU
  useEffect(() => {
    if (!scene) return;
    const footer = footerRef.current;
    if (!footer) return;

    let inFooter = false;

    const sync = () => {
      if (!inFooter) {
        setThemeColor(THEME_PAPER);
        return;
      }
      const phase = footer.querySelector("[data-phase]")?.getAttribute("data-phase");
      const developed = phase === "developing" || phase === "developed";
      const darkSky = sfSunAltitude(activeInstant()) < 0;
      setThemeColor(developed && darkSky ? THEME_NIGHT : THEME_PAPER);
    };

    const io = new IntersectionObserver(
      ([entry]) => {
        inFooter = !!entry?.isIntersecting && entry.intersectionRatio >= 0.35;
        sync();
      },
      { threshold: [0, 0.35] },
    );
    io.observe(footer);

    const mo = new MutationObserver(sync);
    mo.observe(footer, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-phase"] });

    return () => {
      io.disconnect();
      mo.disconnect();
      setThemeColor(THEME_PAPER);
    };
  }, [scene]);

  if (scene) {
    return (
      // on a phone the same 4:5 as the light at the top, so the page opens and closes on one shape
      <footer
        ref={footerRef}
        aria-label="The Golden Gate"
        className="relative isolate aspect-[4/5] w-full overflow-hidden bg-white sm:aspect-auto sm:h-[clamp(380px,64svh,680px)] print:hidden"
      >
        <p className="sr-only">The Golden Gate Bridge from the Marin Headlands, lit as it is right now.</p>
        <div data-scene="golden-gate" className="absolute inset-0">
          {scene}
        </div>
        {/* hairline edge so bright misty daytime skies never melt ambiguously into the white paper */}
        <div aria-hidden className="pointer-events-none absolute inset-0 z-[1] shadow-[inset_0_1px_0_rgb(24_24_27/0.06)]" />
        {/* optional overlay placed on the scene */}
        {children}
      </footer>
    );
  }

  return (
    <footer className="px-6 pb-8 pt-10 sm:px-10">
      <div className="mx-auto flex max-w-[540px] flex-wrap items-baseline justify-between gap-x-6 gap-y-3 text-[13px]">
        <Elsewhere className={onPaper} />
        <p className="text-zinc-500">
          <span suppressHydrationWarning>
            &copy; {new Date().getFullYear()} {site.name}
          </span>
        </p>
      </div>
    </footer>
  );
}

/**
 * Email link that copies the address on a plain click with an in-place
 * crossfade (`email` -> `copied`) and zero horizontal layout shift; modifier
 * clicks or environments without clipboard access fall through to `mailto:`.
 */
function CopyEmail({ text, href, className, pencil }: { text: string; href: string; className: string; pencil: boolean }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef(0);
  const address = href.replace(/^mailto:/i, "");

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return;
    e.preventDefault();
    navigator.clipboard.writeText(address).then(
      () => {
        setCopied(true);
        window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => setCopied(false), COPY_RESET_MS);
      },
      () => {
        window.location.href = href;
      },
    );
  };

  return (
    <>
      <a
        href={href}
        onClick={onClick}
        data-pl={pencil ? `elsewhere-${text}` : undefined}
        data-pl-bare={pencil ? "" : undefined}
        data-copied={copied || undefined}
        aria-label={copied ? "Email copied to clipboard" : `Copy email address (${address})`}
        className={`${className} ${copied ? "!text-zinc-900 no-underline hover:no-underline" : ""}`}
      >
        <span className="relative inline-grid align-baseline">
          <span
            aria-hidden={copied}
            className={`col-start-1 row-start-1 transition-[opacity,filter,transform] duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
              copied ? "scale-[0.96] opacity-0 blur-[2px]" : "scale-100 opacity-100 blur-0"
            }`}
          >
            {text}
          </span>
          <span
            aria-hidden={!copied}
            className={`pointer-events-none absolute inset-y-0 left-1/2 inline-flex -translate-x-1/2 items-center gap-[2.5px] whitespace-nowrap text-zinc-900 transition-[opacity,filter,transform] duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
              copied ? "scale-100 opacity-100 blur-0" : "scale-[0.96] opacity-0 blur-[2px]"
            }`}
          >
            <svg
              aria-hidden
              focusable="false"
              viewBox="0 0 12 12"
              fill="none"
              className="size-[9.5px] shrink-0 translate-y-[0.5px] text-zinc-700"
            >
              <path
                d="M2.25 6.4 4.75 8.9 9.75 3.4"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span>copied</span>
          </span>
        </span>
      </a>
      <span role="status" aria-live="polite" className="sr-only">
        {copied ? "Email copied to clipboard" : ""}
      </span>
    </>
  );
}

/**
 * The socials, and writing once there's something to read. With `pencil`, each
 * link is handed to the PencilLayer around it, which draws a pencil line under
 * it on hover (and nothing at rest).
 */
export function Elsewhere({ className, pencil = false }: { className: string; pencil?: boolean }) {
  return (
    <nav aria-label="Elsewhere">
      <ul role="list" className="flex flex-wrap gap-x-5 gap-y-2">
        {socials.map(({ text, href }) => {
          if (href.startsWith("mailto:")) {
            return (
              <li key={text}>
                <CopyEmail text={text} href={href} className={className} pencil={pencil} />
              </li>
            );
          }
          const away = href.startsWith("http");
          return (
            <li key={text}>
              <a
                href={href}
                target={away ? "_blank" : undefined}
                // "me": the profiles are his, so they can vouch for this page and it for them
                rel={away ? "me noopener noreferrer" : undefined}
                data-pl={pencil ? `elsewhere-${text}` : undefined}
                data-pl-bare={pencil ? "" : undefined}
                className={away ? `${className} group` : className}
              >
                {text}
                {away && (
                  <>
                    <svg
                      aria-hidden
                      focusable="false"
                      data-ext-arrow=""
                      viewBox="0 0 10 10"
                      fill="none"
                      className="pointer-events-none absolute left-full top-[0.3em] ml-[1.5px] size-[9px] translate-x-[-2px] translate-y-[2px] text-zinc-500 opacity-0 transition-[opacity,transform] duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:translate-x-0 group-hover:translate-y-0 group-hover:opacity-55 group-focus-visible:translate-x-0 group-focus-visible:translate-y-0 group-focus-visible:opacity-55"
                    >
                      <path
                        d="M2.9 7.1 7.1 2.9M3.6 2.9h3.5v3.5"
                        stroke="currentColor"
                        strokeWidth="1.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    <span className="sr-only"> (opens in a new tab)</span>
                  </>
                )}
              </a>
            </li>
          );
        })}
        {posts.length > 0 && (
          <li>
            <Link href="/writing" data-pl={pencil ? "elsewhere-writing" : undefined} data-pl-bare={pencil ? "" : undefined} className={className}>
              writing
            </Link>
          </li>
        )}
      </ul>
    </nav>
  );
}
