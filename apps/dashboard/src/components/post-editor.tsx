"use client";

import { Image } from "@tiptap/extension-image";
import { Link } from "@tiptap/extension-link";
import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import { Markdown } from "@tiptap/markdown";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import type { Editor } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import {
  Bold, Columns3, ImagePlus, Italic, Link2, List, ListOrdered, Minus, Quote, Redo2, Rows3, Strikethrough, Table, Trash2, Undo2, Unlink,
} from "lucide-react";
import { Plus_Jakarta_Sans } from "next/font/google";
import { useRef, useState } from "react";
import type { ElementType } from "react";
import { adminApi } from "@/lib/api";
import { cleanPaste, inspectPaste } from "@/lib/paste";
import type { Question } from "./ask-dialog";

/** What the website uses for headings */
const headings = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-website" });

type Props = {
  /** Markdown. Only read at the start; give the editor another `key` to show another text. */
  value: string;
  onChange: (markdown: string) => void;
  ask: (question: Question) => Promise<Record<string, string> | null>;
  onToast: (text: string) => void;
};

const extensions = [
  // The title is the only big heading of a page. Markdown has no underline.
  StarterKit.configure({ heading: { levels: [2, 3] }, underline: false, link: false }),
  // What is typed after a link is not part of it
  Link.extend({ inclusive: false }).configure({ openOnClick: false, defaultProtocol: "https" }),
  Image,
  TableKit.configure({ table: { resizable: false } }),
  Placeholder.configure({ placeholder: "Write your post…" }),
  Markdown,
];

const looksLikeMarkdown = (text: string) => /^(#{1,6}|[-*]|\d+\.|>) |\*\*[^*]+\*\*|\]\(\S+\)/m.test(text);
const picturesIn = (files?: FileList) => [...(files ?? [])].filter((file) => file.type.startsWith("image/"));

/** Shows a post the way the website does, while you write it. */
export function PostEditor({ value, onChange, ask, onToast }: Props) {
  const [uploading, setUploading] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const addPicturesRef = useRef<(files: File[], at?: number) => void>(() => {});

  const editor = useEditor({
    extensions,
    content: value,
    contentType: "markdown",
    immediatelyRender: false,
    // Or "5 * 3 * 2" would turn italic. Markdown is recognised below
    enablePasteRules: ["link"],
    onUpdate: ({ editor: current }) => onChange(current.getMarkdown()),
    editorProps: {
      attributes: { class: "post-text", "aria-label": "Text", role: "textbox", "aria-multiline": "true" },
      transformPastedHTML: cleanPaste,
      handlePaste: (_, event) => {
        const pictures = picturesIn(event.clipboardData?.files);
        const text = event.clipboardData?.getData("text/plain") ?? "";
        const html = event.clipboardData?.getData("text/html") ?? "";
        const { hasText, hasOtherPictures } = inspectPaste(html);
        // Word sends a picture of its text along, which is not meant
        if (pictures.length && !hasText) addPicturesRef.current(pictures);
        else if (!html && looksLikeMarkdown(text)) {
          editor?.commands.insertContent(text.replace(/^# /gm, "## "), { contentType: "markdown" });
        } else {
          if (hasOtherPictures) onToast("Pictures were left out. Add them with the picture button");
          return false;
        }
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        const pictures = picturesIn(event.dataTransfer?.files);
        if (moved || !pictures.length) return false;
        event.preventDefault();
        addPicturesRef.current(pictures, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos);
        return true;
      },
    },
  });

  addPicturesRef.current = async (files, at) => {
    if (!editor || uploading) return;
    for (const file of files) {
      const answers = await ask({
        title: "Add a picture",
        text: file.name,
        confirm: "Add",
        fields: [{ name: "alt", label: "What does it show?", min: 3, max: 200, hint: "For people who cannot see it, and for search engines." }],
      });
      if (!answers) continue;
      setUploading(true);
      try {
        const { url } = await adminApi.uploadPostImage(file);
        const image = { type: "image", attrs: { src: url, alt: answers.alt!.replace(/[[\]]/g, "") } };
        // What is written during the upload moves the place
        const place = at === undefined ? editor.state.selection.to : Math.min(at, editor.state.doc.content.size);
        editor.chain().focus().insertContentAt(place, image).run();
      } catch (error) {
        onToast(error instanceof Error ? error.message : "The picture could not be uploaded. Try again");
      } finally {
        setUploading(false);
      }
    }
  };

  async function addLink() {
    if (!editor) return;
    const isEmpty = editor.state.selection.empty;
    const answers = await ask({
      title: "Add a link",
      confirm: "Add",
      fields: [
        ...(isEmpty ? [{ name: "text", label: "Words to show" }] : []),
        { name: "address", label: "Address", hint: "Such as https://example.com, or /pricing for a page of our own." },
      ],
    });
    if (!answers) return;
    const address = answers.address!;
    const href = /^(https?:|mailto:|\/)/i.test(address) ? address : `https://${address}`;
    const chain = editor.chain().focus();
    if (isEmpty) chain.insertContent({ type: "text", text: answers.text!, marks: [{ type: "link", attrs: { href } }] }).run();
    else chain.setLink({ href }).run();
  }

  return (
    <div className={`post-editor ${headings.variable}`}>
      {editor && <Toolbar editor={editor} uploading={uploading} onLink={addLink} onPicture={() => picker.current?.click()} />}
      <input
        ref={picker}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => {
          addPicturesRef.current(picturesIn(event.target.files ?? undefined));
          event.target.value = "";
        }}
      />
      <EditorContent editor={editor} />
    </div>
  );
}

function Toolbar({ editor, uploading, onLink, onPicture }: { editor: Editor; uploading: boolean; onLink: () => void; onPicture: () => void }) {
  const now = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      style: e.isActive("heading", { level: 2 }) ? "2" : e.isActive("heading", { level: 3 }) ? "3" : "0",
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      strike: e.isActive("strike"),
      link: e.isActive("link"),
      bullets: e.isActive("bulletList"),
      numbers: e.isActive("orderedList"),
      quote: e.isActive("blockquote"),
      table: e.isActive("table"),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });
  const run = () => editor.chain().focus();

  return (
    <div className="post-toolbar" role="toolbar" aria-label="Formatting">
      <select
        aria-label="Style"
        value={now.style}
        onChange={(event) => {
          const level = Number(event.target.value);
          if (level) run().setHeading({ level: level as 2 | 3 }).run();
          else run().setParagraph().run();
        }}
      >
        <option value="0">Text</option>
        <option value="2">Heading</option>
        <option value="3">Small heading</option>
      </select>
      <Tool icon={Bold} label="Bold" on={now.bold} onClick={() => run().toggleBold().run()} />
      <Tool icon={Italic} label="Italic" on={now.italic} onClick={() => run().toggleItalic().run()} />
      <Tool icon={Strikethrough} label="Strike through" on={now.strike} onClick={() => run().toggleStrike().run()} />
      <i />
      <Tool icon={List} label="List" on={now.bullets} onClick={() => run().toggleBulletList().run()} />
      <Tool icon={ListOrdered} label="Numbered list" on={now.numbers} onClick={() => run().toggleOrderedList().run()} />
      <Tool icon={Quote} label="Quote" on={now.quote} onClick={() => run().toggleBlockquote().run()} />
      <i />
      {now.link
        ? <Tool icon={Unlink} label="Remove link" on onClick={() => run().extendMarkRange("link").unsetLink().run()} />
        : <Tool icon={Link2} label="Add a link" onClick={onLink} />}
      <Tool icon={ImagePlus} label="Add a picture" disabled={uploading} onClick={onPicture} />
      <Tool icon={Minus} label="Line across" onClick={() => run().setHorizontalRule().run()} />
      {now.table ? (
        <>
          <Tool icon={Rows3} label="Add a row" onClick={() => run().addRowAfter().run()} />
          <Tool icon={Columns3} label="Add a column" onClick={() => run().addColumnAfter().run()} />
          <Tool icon={Trash2} label="Delete the table" onClick={() => run().deleteTable().run()} />
        </>
      ) : (
        <Tool icon={Table} label="Add a table" onClick={() => run().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} />
      )}
      <i />
      <Tool icon={Undo2} label="Undo" disabled={!now.canUndo} onClick={() => run().undo().run()} />
      <Tool icon={Redo2} label="Redo" disabled={!now.canRedo} onClick={() => run().redo().run()} />
      {uploading && <span role="status">Uploading the picture…</span>}
    </div>
  );
}

function Tool({ icon: Icon, label, on, disabled, onClick }: { icon: ElementType; label: string; on?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={on} disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={onClick}>
      <Icon size={18} />
    </button>
  );
}
