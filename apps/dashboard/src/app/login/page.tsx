"use client";

import { ArrowRight, ShieldCheck } from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import { API_URL, adminApi } from "@/lib/api";

const sessionDurationSeconds = 60 * 60 * 8;

const adminRoles = [
  ["super_admin", "Super admin"],
  ["admin", "Admin"],
  ["trust_safety_manager", "Trust & Safety Manager"],
  ["moderator", "Moderator"],
  ["support", "Support"],
  ["finance", "Finance"],
  ["analyst", "Analyst"],
] as const;

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [status, setStatus] = useState("");
  const [isSigningIn, setIsSigningIn] = useState(false);

  function createSession(nextToken: string, nextRole: string) {
    // The access token is shorter-lived, but is renewed along the way.
    const sessionExpiresAt = Date.now() + sessionDurationSeconds * 1000;
    window.localStorage.setItem("delta_admin_token", nextToken);
    window.localStorage.setItem("delta_admin_role", nextRole);
    window.localStorage.setItem("delta_admin_session_expires_at", String(sessionExpiresAt));
    document.cookie = `delta_admin_session=1; path=/; max-age=${sessionDurationSeconds}; SameSite=Lax`;
    document.cookie = `delta_admin_role=${nextRole}; path=/; max-age=${sessionDurationSeconds}; SameSite=Lax`;
    window.location.href = "/";
  }

  async function signInWithBackend(event: FormEvent) {
    event.preventDefault();
    setStatus("");
    setIsSigningIn(true);
    try {
      const result = await adminApi.signIn({ email: email.trim(), password });
      if (!isStaff(result.user.role)) {
        setStatus("This account cannot open the dashboard. Ask a super admin for access.");
        return;
      }
      window.localStorage.setItem("delta_admin_refresh_token", result.refreshToken);
      createSession(result.accessToken, result.user.role);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Unable to sign in");
    } finally {
      setIsSigningIn(false);
    }
  }

  function saveToken() {
    // Without one, this session ends when the token does.
    window.localStorage.removeItem("delta_admin_refresh_token");
    createSession(token.trim(), roleFromToken(token.trim()));
  }

  const canSignIn = email.trim().length > 3 && password.length > 0 && !isSigningIn;
  const canUseToken = token.trim().length > 20;

  return (
    <main className="login-screen">
      <form className="login-panel" onSubmit={signInWithBackend}>
        <div className="brand-mark" aria-hidden="true">
          <span>Δ</span>
        </div>
        <p className="eyebrow">Delta internal</p>
        <h1>Admin access</h1>
        <p className="login-copy">
          Sign in with your staff account.
        </p>
        <label className="field">
          <span>Email</span>
          <input
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="username"
            type="email"
            autoFocus
          />
        </label>
        <label className="field">
          <span>Password</span>
          <input
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            type="password"
          />
        </label>
        <button className="primary-action" type="submit" disabled={!canSignIn}>
          <ShieldCheck size={18} />
          {isSigningIn ? "Signing in" : "Sign in"}
          <ArrowRight size={18} />
        </button>
        {status && <p className="login-error" role="alert">{status}</p>}
        <details className="login-token">
        <summary>Use an access token</summary>
        <label className="field">
          <span>Token for {API_URL}</span>
          <textarea
            value={token}
            onChange={(event) => setToken(event.target.value)}
            rows={4}
          />
        </label>
        <button className="secondary-action login-secondary" type="button" onClick={saveToken} disabled={!canUseToken}>
          <ShieldCheck size={18} />
          Continue with token
          <ArrowRight size={18} />
        </button>
        </details>
      </form>
    </main>
  );
}

function isStaff(role?: string): role is string {
  return adminRoles.some(([value]) => value === role);
}

function roleFromToken(token: string) {
  try {
    const payload = token.split(".")[1];
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const decoded = JSON.parse(window.atob(padded)) as { role?: string };
    return isStaff(decoded.role) ? decoded.role : "analyst";
  } catch {
    return "analyst";
  }
}
