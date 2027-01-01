import type { ObjectId } from "mongodb";

/** An article on the website's blog, written in the dashboard. */
export interface Post {
  _id: ObjectId;
  /** The last part of its address: /blog/<slug> */
  slug: string;
  title: string;
  /** What search engines show under the title */
  description: string;
  /** Markdown */
  body: string;
  status: "draft" | "published";
  /** When it first went public. Stays when it is hidden again */
  publishedAt?: Date;
  updatedBy: ObjectId;
  createdAt: Date;
  updatedAt: Date;
}
