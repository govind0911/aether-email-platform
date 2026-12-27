import type { MetadataRoute } from "next";

/**
 * AETHER is a private, authenticated workspace rather than a public marketing site.
 * Keep account data and application routes out of search engine indexes.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      disallow: "/",
    },
  };
}
