/** The blog. Posts are written in the dashboard and read from the API. */
export type PostSummary = { slug: string; title: string; description: string; publishedAt: string; updatedAt: string };
export type Post = PostSummary & { body: string };

const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_API_URL;
const KEEP_MS = 60_000;
const kept = new Map<string, { at: number; data: unknown }>();

/** Asks the API at most once a minute, and shows the last answer while the API is down. */
async function read<T>(path: string): Promise<T> {
  const last = kept.get(path);
  if (last && Date.now() - last.at < KEEP_MS) return last.data as T;
  try {
    const response = await fetch(API_URL + path, { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`${path} answered ${response.status}`);
    const { data } = (await response.json()) as { data: T };
    kept.set(path, { at: Date.now(), data });
    return data;
  } catch (error) {
    if (!last) throw error;
    console.error("Showing an older copy:", error);
    return last.data as T;
  }
}

export const listPosts = () => read<PostSummary[]>("/posts");

/** Looks in the list first, so made-up addresses never reach the API. */
export async function getPost(slug: string) {
  const isPublished = (await listPosts()).some((post) => post.slug === slug);
  return isPublished ? read<Post>(`/posts/${slug}`) : null;
}
