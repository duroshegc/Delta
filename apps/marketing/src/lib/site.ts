/** Who runs Delta. Every policy page uses these, so change them here only. */
export const OPERATOR = "CrossWireX";
/** The registered company CrossWireX belongs to. Named in the terms and privacy policy. */
export const LEGAL_OWNER = "DEEDOF HOLDINGS";
export const EMAIL = "admin@crosswirex.com";
export const POLICY_DATE = "December 29, 2026";

export const SITE_URL = "https://delta.crosswirex.app";
export const APP_STORE = process.env.NEXT_PUBLIC_APP_STORE_URL ?? "";
export const PLAY_STORE = process.env.NEXT_PUBLIC_PLAY_STORE_URL ?? "";

/** Until the app is in a store, every button leads to the waitlist. */
export const CTA =
  APP_STORE || PLAY_STORE ? { label: "Get the app", href: "/download" } : { label: "Join the waitlist", href: "/waitlist" };
