import type { Metadata } from "next";
import Link from "next/link";
import { listPosts } from "@/lib/posts";

// Posts come from the API, which is not there while the site is built.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Blog | Delta",
  description: "On meeting people, dating, confidence and better conversations, from the team behind Delta.",
  alternates: { canonical: "/blog" },
};

export default async function BlogPage() {
  const posts = await listPosts();
  return (
    <div className="wrap page">
      <h1>Blog</h1>
      <p className="lede">On meeting people, dating, confidence and better conversations.</p>
      {posts.length > 0 ? (
        <ul className="posts">
          {posts.map((post) => (
            <li key={post.slug}>
              <h2><Link href={`/blog/${post.slug}`}>{post.title}</Link></h2>
              <p>{post.description}</p>
              <time dateTime={post.publishedAt}>
                {new Date(post.publishedAt).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" })}
              </time>
            </li>
          ))}
        </ul>
      ) : (
        <p className="posts-empty">
          There are no posts yet. Until then, read <Link href="/why-delta">why we start with hello</Link> or <Link href="/research">our research</Link>.
        </p>
      )}
    </div>
  );
}
