import Link from "next/link";
import { notFound } from "next/navigation";
import { Article, articleMetadata } from "@/components/article";
import { type Post, getPost } from "@/lib/posts";
import { CTA } from "@/lib/site";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

const aboutOf = (post: Post) => ({
  path: `/blog/${post.slug}`,
  title: post.title,
  description: post.description,
  published: post.publishedAt,
  updated: post.updatedAt,
  // The first picture is what shows when someone shares the post
  image: /!\[[^\]]*\]\((https?:\/\/[^\s)]+)/.exec(post.body)?.[1],
});

export async function generateMetadata({ params }: Props) {
  const post = await getPost((await params).slug);
  return post ? articleMetadata(aboutOf(post)) : {};
}

export default async function PostPage({ params }: Props) {
  const post = await getPost((await params).slug);
  if (!post) notFound();
  return (
    <Article {...aboutOf(post)} type="BlogPosting" body={post.body}>
      <p className="actions">
        <Link className="btn btn-rose" href={CTA.href}>{CTA.label}</Link>
        <Link className="more" href="/blog">All posts</Link>
      </p>
    </Article>
  );
}
