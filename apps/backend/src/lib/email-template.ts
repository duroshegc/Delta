/**
 * How every Delta email looks. Colours are the app's, see
 * apps/flutter/lib/core/theme/app_colors.dart. Mail apps need tables and inline
 * styles; the classes only add dark mode and small screens where those work.
 */

const SITE = "https://delta.crosswirex.app";
const CONTACT = "admin@crosswirex.com";
const BODY = "'DM Sans', -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const DISPLAY = "'Plus Jakarta Sans', -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** Plain text everywhere: it is made safe for HTML here. */
export interface EmailContent {
  title: string;
  /** What the inbox shows after the subject */
  preview: string;
  greeting?: string;
  /** Line breaks are kept. */
  paragraphs: string[];
  steps?: { title: string; text: string }[];
  action?: { label: string; url: string };
  /** Small print, such as how long a link works */
  notes?: string[];
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

const lines = (text: string) => escapeHtml(text).replace(/\r?\n/g, "<br>");

export function renderEmail(content: EmailContent): { html: string; text: string } {
  return { html: renderHtml(content), text: renderText(content) };
}

function renderText({ title, greeting, paragraphs, steps, action, notes }: EmailContent): string {
  return [
    title,
    greeting,
    ...paragraphs,
    steps?.map((step, index) => `${index + 1}. ${step.title}: ${step.text}`).join("\n"),
    action && `${action.label}:\n${action.url}`,
    ...(notes ?? []),
    `Questions? Reply to this email or write to ${CONTACT}.\nDelta, by CrossWireX\n${SITE}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function renderHtml(content: EmailContent): string {
  const { title, preview, greeting, paragraphs, steps, action, notes } = content;
  const paragraph = (html: string) =>
    `<p class="ink" style="margin:0 0 18px;font:400 17px/1.6 ${BODY};color:#241019;">${html}</p>`;
  const small = (html: string, margin = "0 0 10px") =>
    `<p class="ink-2" style="margin:${margin};font:400 14px/1.6 ${BODY};color:#674f5a;">${html}</p>`;

  const stepRows = (steps ?? [])
    .map(
      (step, index) => `<tr>
<td class="rose" width="32" valign="top" style="padding:0 0 18px;font:800 20px/1.3 ${DISPLAY};color:#c42650;">${index + 1}</td>
<td class="ink-2" valign="top" style="padding:0 0 18px;font:400 16px/1.5 ${BODY};color:#674f5a;"><strong class="ink" style="font-weight:600;color:#241019;">${escapeHtml(step.title)}</strong><br>${escapeHtml(step.text)}</td>
</tr>`,
    )
    .join("");

  const url = action && escapeHtml(action.url);
  const button = action
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 28px;"><tr>
<td bgcolor="#d42f5a" style="border-radius:999px;background:#d42f5a;"><a href="${url}" style="display:inline-block;padding:16px 30px;border-radius:999px;font:600 17px/1.2 ${BODY};color:#ffffff;text-decoration:none;">${escapeHtml(action.label)}</a></td>
</tr></table>`
    : "";
  const fallback = action
    ? small(
        `Button not working? Open this link:<br><a class="rose" href="${url}" style="color:#c42650;word-break:break-all;">${url}</a>`,
        "14px 0 0",
      )
    : "";
  const smallPrint = `${(notes ?? []).map((note) => small(lines(note))).join("")}${fallback}`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(title)}</title>
<style>
:root { color-scheme: light dark; supported-color-schemes: light dark; }
@media (max-width: 480px) {
  .side { padding-left: 24px !important; padding-right: 24px !important; }
  .title { font-size: 30px !important; }
}
@media (prefers-color-scheme: dark) {
  .page { background: #171014 !important; }
  .card { background: #241a20 !important; }
  .ink { color: #f8eff3 !important; }
  .ink-2 { color: #cdbac4 !important; }
  .rose { color: #ff7c99 !important; }
  .line { border-color: #45353e !important; }
}
</style>
</head>
<body class="page" style="margin:0;padding:0;background:#fcf8f9;-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preview)}${"&#847;&zwnj;&nbsp;".repeat(60)}</div>
<table role="presentation" class="page" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#fcf8f9" style="background:#fcf8f9;"><tr>
<td align="center" style="padding:32px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;text-align:left;">
<tr><td class="side" style="padding:0 40px 20px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td><img src="${SITE}/icon.png" width="36" height="36" alt="" style="display:block;border:0;border-radius:9px;"></td>
<td class="ink" style="padding-left:10px;font:800 22px/1 ${DISPLAY};letter-spacing:-.03em;color:#241019;">Delta</td>
</tr></table>
</td></tr>
<tr><td class="side" bgcolor="#d42f5a" style="padding:40px 40px 36px;border-radius:24px 24px 0 0;background:#d42f5a;">
<h1 class="title" style="margin:0;font:800 36px/1.12 ${DISPLAY};letter-spacing:-.03em;color:#ffffff;">${escapeHtml(title)}</h1>
</td></tr>
<tr><td class="card side" bgcolor="#ffffff" style="padding:34px 40px 32px;border-radius:0 0 24px 24px;background:#ffffff;">
${greeting ? paragraph(escapeHtml(greeting)) : ""}${paragraphs.map((text) => paragraph(lines(text))).join("")}
${stepRows ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 4px;">${stepRows}</table>` : ""}${button}
${smallPrint ? `<div class="line" style="padding-top:20px;border-top:1px solid #eadfe4;">${smallPrint}</div>` : ""}
</td></tr>
<tr><td class="side" style="padding:24px 40px 0;">
${small(`Questions? Reply to this email or write to <a class="ink-2" href="mailto:${CONTACT}" style="color:#674f5a;">${CONTACT}</a>.`, "0 0 6px")}
${small(`Delta, by CrossWireX &nbsp; <a class="ink-2" href="${SITE}/privacy" style="color:#674f5a;">Privacy</a> &nbsp; <a class="ink-2" href="${SITE}/terms" style="color:#674f5a;">Terms</a>`, "0")}
</td></tr>
</table>
</td></tr></table>
</body>
</html>`;
}
