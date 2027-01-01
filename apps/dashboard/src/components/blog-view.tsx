"use client";

import { ExternalLink, Eye, FileText, Newspaper, Pencil, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { SITE_URL, USE_MOCKS, adminApi } from "@/lib/api";
import type { BlogPost } from "@/types/admin";
import type { Question } from "./ask-dialog";

type Draft = Pick<BlogPost, "title" | "slug" | "description" | "body" | "status" | "publishedAt"> & { id?: string };

const empty: Draft = { title: "", slug: "", description: "", body: "", status: "draft" };
const contentOf = ({ title, slug, description, body }: Draft) => JSON.stringify([title, slug, description, body]);
const day = (value: string) => new Date(value).toLocaleDateString("en-US", { dateStyle: "medium" });

/** Posts are loaded here, not with the rest of the dashboard, so a reload never touches what someone is writing. */
export function BlogView({ ask, onToast }: { ask: (question: Question) => Promise<Record<string, string> | null>; onToast: (text: string) => void }) {
  const [posts, setPosts] = useState<BlogPost[] | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<Draft>(empty);
  const [draft, setDraft] = useState<Draft>(empty);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);

  const changed = contentOf(draft) !== contentOf(saved);

  const load = useCallback(async () => {
    try {
      setPosts(await adminApi.posts());
      setError("");
    } catch (problem) {
      setError(messageOf(problem));
    }
  }, []);

  useEffect(() => void load(), [load]);

  useEffect(() => {
    if (!changed) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [changed]);

  function show(post: Draft) {
    setSaved(post);
    setDraft(post);
  }

  async function open(post: Draft) {
    if (changed && !(await ask({
      title: "Leave without saving?", text: "What you changed in this post will be lost.", confirm: "Leave", danger: true, fields: [],
    }))) return;
    setPreview(false);
    show(post);
  }

  async function run(work: () => Promise<string>) {
    if (USE_MOCKS) return onToast("This is sample data, so nothing was changed");
    setBusy(true);
    try {
      onToast(await work());
      await load();
    } catch (problem) {
      onToast(messageOf(problem));
    } finally {
      setBusy(false);
    }
  }

  const save = (status: BlogPost["status"]) =>
    run(async () => {
      const { title, slug, description, body } = draft;
      show(await adminApi.savePost({ title, slug, description, body, status }, draft.id));
      if (status === "published") return "It is on the website in about a minute";
      return saved.status === "published" ? "It leaves the website in about a minute" : "Draft saved";
    });

  async function remove() {
    const { id, title } = saved;
    if (!id || !(await ask({
      title: "Delete this post?", text: `“${title}” will be gone for good. To take it off the website but keep it, hide it instead.`, confirm: "Delete", danger: true, fields: [],
    }))) return;
    await run(async () => {
      await adminApi.deletePost(id);
      show(empty);
      return "Post deleted";
    });
  }

  const isPublic = saved.status === "published";
  const field = (name: "title" | "slug" | "description" | "body") => ({
    value: draft[name],
    onChange: (event: { target: { value: string } }) => setDraft((current) => ({ ...current, [name]: event.target.value })),
  });

  return (
    <div className="blog-grid">
      <div className="panel">
        <div className="panel-header">
          <div><h2>Posts</h2><p>{SITE_URL.replace("https://", "")}/blog</p></div>
          <Newspaper size={20} />
        </div>
        <button className="primary-inline" type="button" onClick={() => open(empty)}><Plus size={18} />New post</button>
        {error && <p className="notice danger" role="alert">{error}</p>}
        <ul className="blog-list">
          {posts?.map((post) => (
            <li key={post.id}>
              <button type="button" aria-current={post.id === draft.id} onClick={() => open(post)}>
                <strong>{post.title}</strong>
                <span className={`badge tone-${post.status === "published" ? "success" : "neutral"}`}>{post.status}</span>
                <small className="muted">Changed {day(post.updatedAt)}</small>
              </button>
            </li>
          ))}
        </ul>
        {posts?.length === 0 && <p className="muted">No posts yet.</p>}
      </div>

      <form className="panel blog-editor" onSubmit={(event) => event.preventDefault()}>
        <div className="panel-header">
          <div>
            <h2>{draft.id ? "Edit post" : "New post"}</h2>
            <p role="status">{isPublic ? "On the website" : draft.id ? "Draft, only staff can see it" : "Nothing is public until you publish it"}{changed && ". Not saved yet"}</p>
          </div>
          <FileText size={20} />
        </div>
        <label className="field">
          <span>Title</span>
          <input {...field("title")} maxLength={120} />
        </label>
        <label className="field">
          <span>Summary</span>
          <textarea {...field("description")} rows={2} maxLength={200} />
          <small className="muted">Search engines show this under the title. {draft.description.length} characters; 120 to 155 works best.</small>
        </label>
        <label className="field">
          <span>Address</span>
          <input {...field("slug")} maxLength={80} disabled={!!saved.publishedAt} placeholder="Made from the title" autoCapitalize="none" spellCheck={false} />
          <small className="muted">
            {saved.publishedAt ? "It cannot change, because others may link to it." : "Short, with the words people would search for, such as how-to-talk-to-strangers."}
          </small>
        </label>
        {preview ? (
          <div className="blog-preview">
            <h1>{draft.title}</h1>
            <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{draft.body}</ReactMarkdown>
          </div>
        ) : (
          <label className="field">
            <span>Text</span>
            <textarea {...field("body")} rows={20} maxLength={100_000} />
            <small className="muted">## Heading, **bold**, - list, [link text](https://address), ![what the picture shows](https://address of the picture)</small>
          </label>
        )}
        <div className="blog-actions">
          <button className="secondary-action" type="button" onClick={() => setPreview(!preview)}>
            {preview ? <Pencil size={16} /> : <Eye size={16} />}{preview ? "Write" : "Preview"}
          </button>
          {isPublic && <a className="secondary-action" href={`${SITE_URL}/blog/${saved.slug}`} target="_blank" rel="noreferrer"><ExternalLink size={16} />Open</a>}
          {saved.id && <button className="table-action danger" type="button" disabled={busy} onClick={remove}><Trash2 size={16} />Delete</button>}
          <span className="blog-gap" />
          <button className="secondary-action" type="button" disabled={busy || !draft.title.trim() || (!isPublic && !changed)} onClick={() => save("draft")}>
            {isPublic ? "Hide from website" : "Save draft"}
          </button>
          <button className="primary-inline" type="button" disabled={busy || !draft.title.trim() || (isPublic && !changed)} onClick={() => save("published")}>
            {isPublic ? "Save changes" : "Publish"}
          </button>
        </div>
      </form>
    </div>
  );
}

const messageOf = (problem: unknown) => (problem instanceof Error ? problem.message : "That did not work. Try again");
