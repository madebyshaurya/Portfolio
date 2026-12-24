import type { MetadataRoute } from "next";
import { siteDescription, SITE_NAME } from "@/lib/seo";

// remade daily, for his age in the description (see layout.tsx)
export const revalidate = 86400;

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: SITE_NAME,
    short_name: "Shaurya",
    description: siteDescription(),
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#ffffff",
    icons: [
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
      { src: "/apple-icon.png", sizes: "180x180", type: "image/png" },
    ],
  };
}
