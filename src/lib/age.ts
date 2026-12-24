import "server-only";

// Worked out on the server, so a visitor's browser is only ever sent the number.
const BORN = { year: 2011, month: 2, day: 5 };

/** today's date where he lives, whatever clock the server keeps */
const TORONTO = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", year: "numeric", month: "numeric", day: "numeric" });

/**
 * His age in whole years. Call it while rendering, never once as a module
 * loads: the pages that show it are remade once a day has passed (by the
 * first visit after that, which still gets the old copy), and that is what
 * lets it tick over around his birthday without a deploy.
 */
export function ageToday(now = new Date()): number {
  const part = (type: "year" | "month" | "day") => Number(TORONTO.formatToParts(now).find((p) => p.type === type)?.value);
  const month = part("month");
  const had = month > BORN.month || (month === BORN.month && part("day") >= BORN.day);
  return part("year") - BORN.year - (had ? 0 : 1);
}
