"use client";

import { FormEvent, useState } from "react";

export function WaitlistForm() {
  const api = process.env.NEXT_PUBLIC_API_URL;
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [region, setRegion] = useState("");
  const [status, setStatus] = useState<"idle" | "ok" | "err">("idle");
  const [message, setMessage] = useState("");

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!api) {
      setStatus("err");
      setMessage("NEXT_PUBLIC_API_URL is not set. The waitlist cannot submit.");
      return;
    }
    try {
      const response = await fetch(`${api.replace(/\/$/, "")}/waitlist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, name: name || undefined, region: region || undefined }),
      });
      const payload = (await response.json()) as { message?: string; error?: string };
      if (!response.ok) {
        throw new Error(payload.message || payload.error || "Request failed");
      }
      setStatus("ok");
      setMessage(payload.message || "You are on the waitlist.");
    } catch (error) {
      setStatus("err");
      setMessage(error instanceof Error ? error.message : "Request failed");
    }
  }

  return (
    <form className="form" onSubmit={onSubmit}>
      <input type="email" required placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <input placeholder="Name (optional)" value={name} onChange={(e) => setName(e.target.value)} />
      <input placeholder="Region (optional)" value={region} onChange={(e) => setRegion(e.target.value)} />
      <button className="btn btn-primary" type="submit">
        Join waitlist
      </button>
      {status === "ok" ? <p className="ok">{message}</p> : null}
      {status === "err" ? <p className="err">{message}</p> : null}
    </form>
  );
}
