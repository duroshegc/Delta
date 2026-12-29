"use client";

import { FormEvent, useState } from "react";

const api = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/$/, "");

export function WaitlistForm() {
  const [email, setEmail] = useState("");
  const [region, setRegion] = useState("");
  const [status, setStatus] = useState<"idle" | "busy" | "ok" | "err">("idle");
  const [message, setMessage] = useState("");

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setStatus("busy");
    try {
      const response = await fetch(`${api}/waitlist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, region: region || undefined }),
      });
      const payload = (await response.json()) as { message?: string };
      if (!response.ok) throw new Error(payload.message || "That did not work. Check the address and try again.");
      setStatus("ok");
    } catch (error) {
      setStatus("err");
      setMessage(error instanceof TypeError ? "We could not reach Delta. Check your connection and try again." : (error as Error).message);
    }
  }

  if (status === "ok") {
    return <p className="done" role="status">You are on the waitlist. We will write when Delta opens where you live.</p>;
  }

  return (
    <form className="form" method="post" onSubmit={onSubmit}>
      <label htmlFor="waitlist-email">Email</label>
      <input id="waitlist-email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      <label htmlFor="waitlist-region">City or country <span>(optional)</span></label>
      <input id="waitlist-region" autoComplete="country-name" value={region} onChange={(e) => setRegion(e.target.value)} />
      <button className="btn btn-rose" type="submit" disabled={status === "busy"}>
        {status === "busy" ? "Joining…" : "Join the waitlist"}
      </button>
      {status === "err" ? <p className="err" role="alert">{message}</p> : null}
      <p className="note">We only use this to tell you about the launch. See our <a href="/privacy">privacy policy</a>.</p>
    </form>
  );
}
