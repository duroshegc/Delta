import { SITE_URL } from "@/lib/site";

const pages = ["", "/features", "/pricing", "/safety", "/download", "/waitlist", "/guidelines", "/child-safety", "/terms", "/privacy", "/contact", "/delete-account"];

export default function sitemap() {
  return pages.map((page) => ({ url: SITE_URL + page }));
}
