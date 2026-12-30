import assert from "node:assert/strict";
import { test } from "node:test";
import { renderEmail } from "../src/lib/email-template";

test("emails carry the same message as HTML and as plain text", () => {
  const url = "https://example.com/auth/verify-email?token=a&b=1";
  const { html, text } = renderEmail({
    title: "Confirm your email",
    preview: "One tap",
    greeting: "Hi Ada,",
    paragraphs: ["Welcome."],
    steps: [{ title: "Add photos", text: "We check them." }],
    action: { label: "Confirm", url },
    notes: ["Works for 24 hours."],
  });
  for (const part of ["Confirm your email", "Hi Ada,", "Welcome.", "Add photos", "We check them.", "Works for 24 hours."]) {
    assert.ok(html.includes(part), `HTML: ${part}`);
    assert.ok(text.includes(part), `text: ${part}`);
  }
  assert.ok(text.includes(url));
  assert.ok(html.includes(`href="${url.replace("&", "&#38;")}"`));
});

test("what people type can't add anything to an email", () => {
  const typed = `<img src=x onerror="alert(1)">`;
  const { html } = renderEmail({
    title: typed, preview: typed, greeting: typed, paragraphs: [`${typed}\nsecond line`],
    steps: [{ title: typed, text: typed }], action: { label: typed, url: `https://x.y/"${typed}` }, notes: [typed],
  });
  assert.ok(!html.includes("<img src=x"));
  assert.ok(html.includes("<br>second line"));
});
