import type { MDXComponents } from "mdx/types";
import { components } from "@/components/writing/mdx";

// Required by @next/mdx. Every post in src/content/writing renders with these.
export function useMDXComponents(): MDXComponents {
  return components;
}
