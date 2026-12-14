/** Semantic page zone: 0 = dappled hero, 1 = story column, 2 = Golden Gate footer, -1 = away */
export type Zone = -1 | 0 | 1 | 2;
export type ActiveZone = 0 | 1 | 2;

export type CountryCount = {
  /** ISO-3166 alpha-2 code (or "XX" when unknown) */
  c: string;
  /** Active visitors from this country */
  n: number;
};

export type WirePeer = {
  cc: string;
  city?: string;
  z: Zone;
  u: number;
  v: number;
  a: number;
};

export type ServerMessage =
  | {
      t: "s";
      id: string;
      cc: string;
      city?: string;
      n: number;
      p: CountryCount[];
      c: Record<string, WirePeer>;
    }
  | { t: "p"; n: number; p: CountryCount[] }
  | { t: "m"; id: string; cc: string; z: ActiveZone; u: number; v: number }
  | { t: "k"; id: string; cc: string; z: ActiveZone; u: number; v: number }
  | { t: "a"; id: string }
  | { t: "l"; id: string };

/** Cohesive muted editorial accents matching International Orange, bay slate, maple sage, ochre, plum, graphite */
const ACCENTS = ["#e8533a", "#2f7cf6", "#16a05a", "#e3920e", "#8b5cf6", "#e0457b"] as const;

export function accentFor(id: string): string {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ACCENTS[(h >>> 0) % ACCENTS.length];
}

export function isValidCountry(code: string): boolean {
  return /^[A-Z]{2}$/.test(code) && code !== "XX" && code !== "T1";
}

export function toFlag(code: string): string {
  if (!isValidCountry(code)) return "";
  return String.fromCodePoint(127397 + code.charCodeAt(0), 127397 + code.charCodeAt(1));
}

const SHORT_NAMES: Record<string, string> = {
  US: "usa",
  GB: "uk",
  AE: "uae",
  KR: "south korea",
  NZ: "new zealand",
  ZA: "south africa",
  HK: "hong kong",
  SG: "singapore",
  NL: "netherlands",
  CH: "switzerland",
};

let regionNames: Intl.DisplayNames | null | undefined;

function displayRegion(code: string): string {
  if (!isValidCountry(code)) return "somewhere";
  try {
    if (regionNames === undefined) {
      regionNames = typeof Intl !== "undefined" && "DisplayNames" in Intl ? new Intl.DisplayNames(["en"], { type: "region" }) : null;
    }
    return (regionNames?.of(code) ?? code).toLowerCase();
  } catch {
    return code.toLowerCase();
  }
}

export function shortCountryLabel(code: string): string {
  if (!isValidCountry(code)) return "visitor";
  return SHORT_NAMES[code] ?? displayRegion(code);
}

export function fullCountryLabel(code: string): string {
  return displayRegion(code);
}

export type PageRects = {
  hero: DOMRect | null;
  main: DOMRect | null;
  col: DOMRect | null;
  footer: DOMRect | null;
  vw: number;
  vh: number;
};

export function measurePageRects(): PageRects {
  return {
    hero: document.querySelector<HTMLElement>("[data-hero-frame]")?.getBoundingClientRect() ?? null,
    main: document.querySelector<HTMLElement>("main")?.getBoundingClientRect() ?? null,
    col: document.querySelector<HTMLElement>("main article")?.getBoundingClientRect() ?? null,
    footer: document.querySelector<HTMLElement>('footer[aria-label="The Golden Gate"]')?.getBoundingClientRect() ?? null,
    vw: window.innerWidth,
    vh: window.innerHeight,
  };
}

/**
 * Projects local pointer viewport coordinates into semantic page coordinates so
 * two visitors on different monitor widths and scroll positions see each other
 * pointing at the exact same maple leaf, essay word, or Golden Gate tower.
 */
export function clientToZone(clientX: number, clientY: number, r: PageRects): { z: ActiveZone; u: number; v: number } | null {
  if (r.hero && r.hero.width > 1 && r.hero.height > 1 && clientY >= r.hero.top && clientY <= r.hero.bottom) {
    return {
      z: 0,
      u: (clientX - r.hero.left) / r.hero.width,
      v: (clientY - r.hero.top) / r.hero.height,
    };
  }
  if (r.footer && r.footer.width > 1 && r.footer.height > 1 && clientY >= r.footer.top && clientY <= r.footer.bottom) {
    return {
      z: 2,
      u: (clientX - r.footer.left) / r.footer.width,
      v: (clientY - r.footer.top) / r.footer.height,
    };
  }
  if (r.main && r.main.height > 1) {
    const colW = r.col && r.col.width > 1 ? r.col.width : Math.min(560, r.vw);
    const colCenter = r.col && r.col.width > 1 ? r.col.left + r.col.width / 2 : r.vw / 2;
    return {
      z: 1,
      u: (clientX - colCenter) / colW,
      v: (clientY - r.main.top) / r.main.height,
    };
  }
  return null;
}

/** Projects a peer's semantic page coordinates back to current viewer viewport pixels */
export function zoneToClient(z: ActiveZone, u: number, v: number, r: PageRects): { x: number; y: number; inView: boolean } | null {
  let x: number;
  let y: number;
  if (z === 0) {
    if (!r.hero || r.hero.width < 2 || r.hero.height < 2) return null;
    x = r.hero.left + u * r.hero.width;
    y = r.hero.top + v * r.hero.height;
  } else if (z === 2) {
    if (!r.footer || r.footer.width < 2 || r.footer.height < 2) return null;
    x = r.footer.left + u * r.footer.width;
    y = r.footer.top + v * r.footer.height;
  } else {
    if (!r.main || r.main.height < 2) return null;
    const colW = r.col && r.col.width > 1 ? r.col.width : Math.min(560, r.vw);
    const colCenter = r.col && r.col.width > 1 ? r.col.left + r.col.width / 2 : r.vw / 2;
    x = colCenter + u * colW;
    y = r.main.top + v * r.main.height;
  }
  const margin = 56;
  const inView = x >= -margin && x <= r.vw + margin && y >= -margin && y <= r.vh + margin;
  return { x, y, inView };
}

/** Resolves the WebSocket URL for the PartyServer room (honors local ?presenceHost= for tests) */
export function resolvePresenceUrl(): string | null {
  let raw = (process.env.NEXT_PUBLIC_PARTYKIT_HOST ?? "").trim();
  let extraQuery = "";
  if (typeof window !== "undefined") {
    const params = new URLSearchParams(window.location.search);
    const override = params.get("presenceHost")?.trim();
    if (override && /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(override)) {
      raw = override;
    }
    const cc = params.get("cc")?.trim().toUpperCase();
    if (cc && /^[A-Z]{2}$/.test(cc) && /^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname)) {
      extraQuery = `?cc=${cc}`;
    }
  }
  if (!raw) return null;

  const clean = raw.replace(/^(https?|wss?):\/\//i, "").replace(/\/+$/, "");
  const isLocal = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(clean);
  const proto = isLocal ? "ws" : "wss";
  return `${proto}://${clean}/parties/cursor-room/main${extraQuery}`;
}
