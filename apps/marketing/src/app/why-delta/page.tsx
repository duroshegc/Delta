import Link from "next/link";
import { Article, articleMetadata } from "@/components/article";
import { readContent } from "@/lib/content";
import { CTA } from "@/lib/site";

const about = {
  path: "/why-delta",
  title: "We can reach anyone, and we don’t know who lives next door",
  description: "Why feeds, swiping and live streams leave people lonely, and why Delta starts with two people who choose each other, and a conversation.",
  published: "2027-01-01",
};

export const metadata = articleMetadata(about);

export default function WhyDeltaPage() {
  return (
    <Article {...about} body={readContent("why-delta.md")}>
      <p className="actions">
        <Link className="btn btn-rose" href={CTA.href}>{CTA.label}</Link>
        <Link className="more" href="/research">Read the research behind this</Link>
      </p>
    </Article>
  );
}
