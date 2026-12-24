import { socials } from "@/components/story/content";
import type { Post } from "@/content/writing/types";
import { ageToday } from "./age";

export const SITE_URL = "https://www.shauryag.com";
export const SITE_NAME = "Shaurya Gupta";
export const SITE_HANDLE = "@madebyshaurya";

/** 45 chars — clear identity + primary search entities without SERP truncation */
export const SITE_TITLE = "Shaurya Gupta, helping build Trident (YC S26)";

/**
 * 134 chars — fits desktop and mobile SERP snippets cleanly without mid-word clipping.
 * A function, called at each render, so his age in it stays today's.
 */
export const siteDescription = () =>
  `Shaurya Gupta, ${ageToday()}, helping build Trident (YC S26), autonomous AI security. Apple Swift Student Challenge & Buildspace S5 grant winner.`;

export const OG_ALT =
  "Shaurya Gupta, helping build Trident (YC S26), set beneath sunlit maple leaf shadows on a warm wall";

export const SITE_KEYWORDS = [
  "Shaurya Gupta",
  "shauryag",
  "madebyshaurya",
  "Trident",
  "Trident Security",
  "YC S26",
  "Y Combinator S26",
  "Autonomous AI Security",
  "Apple Swift Student Challenge",
  "Fizzix",
  "Buildspace S5",
  "Ace It",
  "SpendSmart",
  "Hamilton Ontario",
  "Software Engineer",
];

const PERSON_ID = `${SITE_URL}/#person`;
const WEBSITE_ID = `${SITE_URL}/#website`;
const PROFILE_PAGE_ID = `${SITE_URL}/#profilepage`;
const TRIDENT_ID = "https://trident.security/#organization";
const OG_IMAGE_URL = `${SITE_URL}/opengraph-image.jpg`;

const socialProfiles = socials.filter((s) => s.href.startsWith("http")).map((s) => s.href);

/**
 * Linked Schema.org @graph for the homepage: ProfilePage, WebSite, Person,
 * Trident Organization, and notable SoftwareApplication projects.
 */
export function homeJsonLd() {
  const description = siteDescription();
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": WEBSITE_ID,
        url: SITE_URL,
        name: SITE_NAME,
        alternateName: ["shauryag", "madebyshaurya"],
        description,
        inLanguage: "en-US",
        publisher: { "@id": PERSON_ID },
      },
      {
        "@type": "ProfilePage",
        "@id": PROFILE_PAGE_ID,
        url: SITE_URL,
        name: SITE_TITLE,
        description,
        inLanguage: "en-US",
        isPartOf: { "@id": WEBSITE_ID },
        mainEntity: { "@id": PERSON_ID },
        primaryImageOfPage: {
          "@type": "ImageObject",
          url: OG_IMAGE_URL,
          width: 1200,
          height: 630,
          caption: OG_ALT,
        },
      },
      {
        "@type": "Organization",
        "@id": TRIDENT_ID,
        name: "Trident",
        url: "https://trident.security",
        description: "YC S26 startup building an autonomous security team for the AI era.",
      },
      {
        "@type": "Person",
        "@id": PERSON_ID,
        name: SITE_NAME,
        givenName: "Shaurya",
        familyName: "Gupta",
        alternateName: ["madebyshaurya", "shauryag"],
        url: SITE_URL,
        email: "mailto:shaurya50211@gmail.com",
        image: {
          "@type": "ImageObject",
          url: OG_IMAGE_URL,
          width: 1200,
          height: 630,
        },
        description,
        homeLocation: {
          "@type": "Place",
          name: "Hamilton, Ontario, Canada",
          address: {
            "@type": "PostalAddress",
            addressLocality: "Hamilton",
            addressRegion: "ON",
            addressCountry: "CA",
          },
        },
        worksFor: { "@id": TRIDENT_ID },
        award: [
          "Apple Swift Student Challenge Winner (WWDC)",
          "Buildspace S5 Grant Winner (20 of 70,000)",
        ],
        knowsAbout: [
          "Autonomous AI Security",
          "Software Engineering",
          "Swift",
          "SwiftUI",
          "iOS Development",
          "TypeScript",
          "Next.js",
          "WebGL",
          "Full-Stack Engineering",
        ],
        sameAs: socialProfiles,
        mainEntityOfPage: { "@id": PROFILE_PAGE_ID },
      },
      {
        "@type": "SoftwareApplication",
        name: "Fizzix",
        applicationCategory: "EducationalApplication",
        operatingSystem: "iPadOS",
        description: "A physics playground for iPad that won Apple's Swift Student Challenge.",
        url: "https://github.com/madebyshaurya/Fizzix",
        codeRepository: "https://github.com/madebyshaurya/Fizzix",
        award: "Apple Swift Student Challenge Winner",
        author: { "@id": PERSON_ID },
        creator: { "@id": PERSON_ID },
      },
      {
        "@type": "SoftwareApplication",
        name: "Ace It",
        applicationCategory: "EducationalApplication",
        description: "Turns study notes into flashcards and quizzes; built during Buildspace S5.",
        url: "https://buildspace.so/s5/ty-s5",
        award: "Buildspace S5 Grant Winner (20 of 70,000)",
        author: { "@id": PERSON_ID },
        creator: { "@id": PERSON_ID },
      },
      {
        "@type": "SoftwareApplication",
        name: "SpendSmart",
        applicationCategory: "FinanceApplication",
        description: "An open-source AI receipt tracker.",
        url: "https://github.com/madebyshaurya/SpendSmart",
        codeRepository: "https://github.com/madebyshaurya/SpendSmart",
        author: { "@id": PERSON_ID },
        creator: { "@id": PERSON_ID },
      },
    ],
  };
}

/** Linked BlogPosting + BreadcrumbList JSON-LD for individual writing posts */
export function articleJsonLd(post: Post) {
  const postUrl = `${SITE_URL}/writing/${post.slug}`;
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "BlogPosting",
        "@id": `${postUrl}#article`,
        headline: post.title,
        description: post.summary,
        url: postUrl,
        mainEntityOfPage: postUrl,
        datePublished: post.date,
        dateModified: post.date,
        inLanguage: "en-US",
        keywords: post.tags,
        author: { "@id": PERSON_ID, "@type": "Person", name: SITE_NAME, url: SITE_URL },
        publisher: { "@id": PERSON_ID, "@type": "Person", name: SITE_NAME, url: SITE_URL },
        image: OG_IMAGE_URL,
        isPartOf: { "@id": WEBSITE_ID },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: SITE_URL },
          { "@type": "ListItem", position: 2, name: "Writing", item: `${SITE_URL}/writing` },
          { "@type": "ListItem", position: 3, name: post.title, item: postUrl },
        ],
      },
    ],
  };
}

/** Safely serialize JSON-LD for inline <script type="application/ld+json"> */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
