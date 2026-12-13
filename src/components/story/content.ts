// Every word on the homepage, in one place. Edit freely: the page finds the
// links and pencil marks by the exact text below, so if a phrase changes,
// change it here too (a phrase that can't be found is simply left plain,
// with a warning in the dev console).
//
// Type plain ' and " as usual; the page sets them as curly quotes.

/** the story, one string per paragraph; the last one is the sign-off */
export const story: string[] = [
  "i'm shaurya, 15, from hamilton. i started coding at 9 on scratch, got my first macbook at 11, and taught myself swift.",
  "at 13 i won apple's swift student challenge with fizzix, a physics playground for ipad. they invited me to my first wwdc, where i got to meet tim cook and mkbhd.",
  "that summer during buildspace s5, i made ace it to turn notes into flashcards and quizzes. people paid for it, and i was the youngest of 20 grant winners out of 75,000.",
  "at 14 i built spendsmart, an open-source ai receipt tracker, and got my first taste of going viral.",
  "now i'm a founding engineer at trident, a yc s26 startup building an autonomous security team for the ai era.",
  "if you're building something cool, i'd love to hear about it.",
];

/** signed in pencil under the story */
export const signature = "shaurya";

/** the first time this number appears in the story, it's shown live (and ticks over on his birthday) */
export const age = "15";

export type Link = { text: string; href: string };

/** each link goes on the first place its text appears in the story */
export const storyLinks: Link[] = [
  { text: "fizzix", href: "https://github.com/madebyshaurya/Fizzix" },
  { text: "my first wwdc", href: "https://x.com/madebyshaurya/status/1775994618137493820" },
  // his wwdc day post, which names them both
  { text: "tim cook and mkbhd", href: "https://x.com/madebyshaurya/status/1800304469047173300" },
  { text: "buildspace s5", href: "https://buildspace.so" },
  { text: "20 grant winners", href: "https://buildspace.so/s5/ty-s5" },
  { text: "spendsmart", href: "https://github.com/madebyshaurya/SpendSmart" },
  { text: "trident", href: "https://tridentsecurity.io" },
  { text: "hear about it", href: "mailto:shaurya50211@gmail.com" },
];

export type Mark =
  | { kind: "underline" | "scribble" | "circle"; text: string }
  | { kind: "arrow-note"; text: string; note: string };

/** pencil marks on the story, as if he went over a printout of it */
export const marks: Mark[] = [
  { kind: "underline", text: "my first wwdc" },
  { kind: "arrow-note", text: "going viral", note: "1.6m views on launch" },
  { kind: "circle", text: "yc s26" },
];

export const socials: Link[] = [
  { text: "github", href: "https://github.com/madebyshaurya" },
  { text: "x", href: "https://x.com/madebyshaurya" },
  { text: "linkedin", href: "https://linkedin.com/in/shauryaguptaaa" },
  { text: "email", href: "mailto:shaurya50211@gmail.com" },
];

export const site = {
  name: "Shaurya Gupta",
  /** search results and link previews */
  description: "i'm shaurya, 15, a founding engineer at trident (yc s26), building an autonomous security team for the ai era.",
};
