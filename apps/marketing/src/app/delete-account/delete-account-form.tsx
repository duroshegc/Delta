"use client";

import { FormEvent, useState } from "react";

const api = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/$/, "");

async function call(path: string, method: string, body: object, token?: string) {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401) throw new Error("The email address or password is wrong.");
    throw new Error(payload.message || "Something went wrong. Try again, or write to us.");
  }
  return payload;
}

export function DeleteAccountForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [sure, setSure] = useState(false);
  const [status, setStatus] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState("");

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setStatus("busy");
    try {
      const { data } = await call("/auth/signin", "POST", { email: email.trim(), password });
      await call("/users/me", "DELETE", { password, confirmation: "DELETE_MY_ACCOUNT" }, data.accessToken);
      setPassword("");
      setStatus("done");
    } catch (cause) {
      setError(
        cause instanceof TypeError
          ? "We could not reach Delta. Check your connection and try again."
          : (cause as Error).message,
      );
      setStatus("idle");
    }
  }

  if (status === "done") {
    return <p className="ok" role="status">Your account has been deleted.</p>;
  }

  return (
    <form className="form" method="post" onSubmit={onSubmit}>
      <label htmlFor="email">Email</label>
      <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      <label htmlFor="password">Password</label>
      <input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      <label>
        <input type="checkbox" required checked={sure} onChange={(e) => setSure(e.target.checked)} />{" "}
        I understand that this deletes my account for good.
      </label>
      <button className="btn btn-danger" type="submit" disabled={status === "busy"}>
        {status === "busy" ? "Deleting…" : "Delete my account"}
      </button>
      {error ? <p className="err" role="alert">{error}</p> : null}
    </form>
  );
}
