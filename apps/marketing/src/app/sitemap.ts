import type { MetadataRoute } from "next";
import { listPosts } from "@/lib/posts";
import { SITE_URL } from "@/lib/site";

// It lists the blog posts, which come from the API.
export const dynamic = "force-dynamic";

const pages = ["", "/features", "/pricing", "/safety", "/why-delta", "/research", "/blog", "/download", "/waitlist", "/guidelines", "/child-safety", "/terms", "/privacy", "/contact", "/delete-account"];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const posts = await listPosts().catch(() => []);
  return [
    ...pages.map((page) => ({ url: SITE_URL + page })),
    ...posts.map((post) => ({ url: `${SITE_URL}/blog/${post.slug}`, lastModified: post.updatedAt })),
  ];
}
