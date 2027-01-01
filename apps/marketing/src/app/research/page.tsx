import Link from "next/link";
import { Article, articleMetadata } from "@/components/article";
import { readContent } from "@/lib/content";

const about = {
  path: "/research",
  title: "Talking first: why dating and social apps fall short on connection",
  description: "A position paper on loneliness, social media, dating apps and live video, what research on talking to strangers suggests instead, and how we would test it.",
  published: "2027-01-01",
};

export const metadata = articleMetadata(about);

export default function ResearchPage() {
  return (
    <Article {...about} type="ScholarlyArticle" body={readContent("research.md")}>
      <p><Link href="/why-delta">Read the short version</Link></p>
    </Article>
  );
}
