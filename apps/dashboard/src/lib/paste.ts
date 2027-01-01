import { API_URL } from "./api";

const isOurs = (image: HTMLImageElement) => image.getAttribute("src")?.startsWith(`${API_URL}/media/files/`);
const open = (html: string) => new DOMParser().parseFromString(html, "text/html");

/** What the clipboard holds besides text. Pictures of other websites are left out: they can vanish any day. */
export function inspectPaste(html: string) {
  const { body } = open(html);
  const pictures = [...body.querySelectorAll("img")];
  return { hasText: Boolean(body.textContent?.trim()), hasOtherPictures: pictures.some((image) => !isOurs(image)) };
}

/** Turns what Word, Google Docs and websites put on the clipboard into plain, clean HTML. */
export function cleanPaste(html: string) {
  const page = open(html);
  page.querySelectorAll("img").forEach((image) => isOurs(image) || image.remove());
  // Google Docs puts these between paragraphs
  page.querySelectorAll("br").forEach((line) => {
    if (line.previousElementSibling?.matches("p, h1, h2, h3, h4, ul, ol, div") || line.nextElementSibling?.matches("p, h1, h2, h3, h4, ul, ol, div")) line.remove();
  });
  listsFromWord(page);
  // The title of a post is the only big heading on its page
  page.querySelectorAll("h1").forEach((heading) => {
    const smaller = page.createElement("h2");
    smaller.append(...heading.childNodes);
    heading.replaceWith(smaller);
  });
  return page.body.innerHTML;
}

/** Word writes a list as paragraphs that start with a typed "·" or "1." */
function listsFromWord(page: Document) {
  let previous: Element | null = null;
  let lists: HTMLElement[] = [];
  for (const line of page.querySelectorAll<HTMLElement>("p[style*='mso-list']")) {
    const [, list, depth] = /mso-list:\s*(l\d+) level(\d+)/.exec(line.getAttribute("style")!) ?? [];
    const marker = [...line.querySelectorAll("span")].find((span) => /mso-list:\s*ignore/i.test(span.getAttribute("style") ?? ""));
    if (!list || !marker) continue;
    const kind = /^\s*\w{1,4}[.)]/.test(marker.textContent ?? "") ? "ol" : "ul";
    marker.remove();

    const follows = previous && line.previousElementSibling === previous && lists[0]?.dataset.list === list;
    if (!follows) lists = [];
    lists.length = Math.min(lists.length, Number(depth));
    if (lists.length < Number(depth)) {
      const fresh = page.createElement(kind);
      fresh.dataset.list = list;
      const parent = lists.at(-1)?.lastElementChild;
      if (parent) parent.append(fresh);
      else line.before(fresh);
      lists.push(fresh);
    }
    const item = page.createElement("li");
    const text = page.createElement("p");
    text.append(...line.childNodes);
    item.append(text);
    lists.at(-1)!.append(item);
    line.remove();
    previous = lists[0]!;
  }
}
