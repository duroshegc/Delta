import type { ReactNode } from "react";
import { EMAIL, POLICY_DATE } from "@/lib/site";

export function Policy({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="wrap prose">
      <h1>{title}</h1>
      <p className="note">Last updated {POLICY_DATE}</p>
      {children}
    </div>
  );
}

export function Email({ subject }: { subject?: string }) {
  const query = subject ? `?subject=${encodeURIComponent(subject)}` : "";
  return <a href={`mailto:${EMAIL}${query}`}>{EMAIL}</a>;
}
