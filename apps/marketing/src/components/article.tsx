import type { Metadata } from "next";
import type { ReactNode } from "react";
import sharePicture from "@/app/opengraph-image.png";
import { SITE_URL } from "@/lib/site";
import { Markdown } from "./markdown";

type About = { path: string; title: string; description: string; published: string; updated?: string; image?: string };

/** Its address changes with the picture. Copies at a fixed one are kept for a year. */
const SHARE_IMAGE = SITE_URL + sharePicture.src;

const isoDay = (date: string) => date.slice(0, 10);
const longDay = (date: string) =>
  new Date(date).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });

/** What search engines and shared links show. */
export function articleMetadata({ path, title, description, published, updated, image = SHARE_IMAGE }: About): Metadata {
  return {
    title: `${title} | Delta`,
    description,
    alternates: { canonical: path },
    openGraph: {
      siteName: "Delta", type: "article", url: path, title, description,
      publishedTime: published, modifiedTime: updated, images: image,
    },
  };
}

type ArticleProps = About & { type?: "Article" | "BlogPosting" | "ScholarlyArticle"; body: string; children?: ReactNode };

export function Article({ path, title, description, published, updated, image = SHARE_IMAGE, type = "Article", body, children }: ArticleProps) {
  const team = { "@type": "Organization", name: "Delta", url: SITE_URL };
  const data = {
    "@context": "https://schema.org",
    "@type": type,
    headline: title,
    description,
    datePublished: published,
    dateModified: updated ?? published,
    author: team,
    publisher: team,
    image,
    mainEntityOfPage: SITE_URL + path,
  };
  const changed = updated && isoDay(updated) !== isoDay(published);
  return (
    <article className="wrap prose">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }} />
      <h1>{title}</h1>
      <p className="note">
        By the Delta team, <time dateTime={isoDay(published)}>{longDay(published)}</time>
        {changed && <>. Updated <time dateTime={isoDay(updated)}>{longDay(updated)}</time></>}
      </p>
      <Markdown>{body}</Markdown>
      {children}
    </article>
  );
}
