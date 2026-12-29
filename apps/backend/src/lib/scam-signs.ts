/**
 * Signs of a scam in what someone writes. Each is innocent on its own now and
 * then, so scam-risk.ts counts how many people they wrote it to.
 */

/** Undoes "Wh@ts app", "t e l e g r a m" and letters from other alphabets that look alike. */
const LOOKALIKES: Record<string, string> = {
  "@": "a", "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "$": "s", "!": "i",
  "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "х": "x", "і": "i", "т": "t",
};
const APPS = /whatsapp|telegram|wechat|snapchat|googlechat|googlehangouts?|viber/;

const plain = (text: string) =>
  text.normalize("NFKC").toLowerCase().replace(/[\u200b-\u200f\u2060\ufeff]/g, "");
const squeezed = (text: string) =>
  [...plain(text)].map((letter) => LOOKALIKES[letter] ?? letter).join("").replace(/[^a-z]/g, "");

const CONTACT = [
  /(?:\+|\b)\d(?:[\s().-]{0,3}\d){8,13}\b/,
  /\b[\w.+-]+@[\w-]+\.[a-z]{2,}\b/,
  /\bhttps?:\/\/|\bwww\.|\b(?:t\.me|wa\.me|bit\.ly)\//,
];

const MONEY = "(?:money|cash|funds?|[$€£₦₹]\\s?\\d|\\d[\\d,.]*\\s?(?:dollars|euros|pounds|usd|eur|gbp|naira|rupees))";
const ASKS = [
  /\b(?:gift ?cards?|western union|money ?gram|wire transfer|cash ?app|zelle|usdt)\b/,
  new RegExp(`\\b(?:send|lend|loan|borrow|transfer|wire|spare)\\b[^.!?]{0,40}${MONEY}`),
  /\b(?:invest(?:ing|ments?)?|trad(?:e|ing))\b[^.!?]{0,60}\b(?:crypto\w*|bitcoin|btc|forex|profits?|returns)\b/,
  /\b(?:crypto\w*|bitcoin|btc|forex)\b[^.!?]{0,60}\b(?:invest(?:ing|ments?)?|trading|platform|profits?|returns)\b/,
];

export const asksToLeave = (text: string) =>
  APPS.test(squeezed(text)) || CONTACT.some((pattern) => pattern.test(plain(text)));

export const asksForMoney = (text: string) => ASKS.some((pattern) => pattern.test(plain(text)));

/** The same for "Hi Ana, 23 and cute!" and "hi Eva 25 and cute". Empty when too short to mean anything. */
export function templateOf(text: string, recipientName = ""): string {
  const name = plain(recipientName).split(/\s+/)[0];
  const words = plain(text).match(/\p{L}+/gu) ?? [];
  const template = words.filter((word) => word !== name).join(" ");
  return template.length >= 20 ? template : "";
}
