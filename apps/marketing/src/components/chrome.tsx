import Link from "next/link";
import type { ReactNode } from "react";

const links = [
  ["Features", "/features"],
  ["Safety", "/safety"],
  ["Pricing", "/pricing"],
  ["Download", "/download"],
  ["Waitlist", "/waitlist"],
];

export function Chrome({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="header">
        <div className="wrap nav">
          <Link href="/" className="brand">
            Delta
          </Link>
          <nav className="links">
            {links.map(([label, href]) => (
              <Link key={href} href={href}>
                {label}
              </Link>
            ))}
          </nav>
        </div>
      </header>
      <main className="wrap">{children}</main>
      <footer className="footer">
        <div className="wrap nav">
          <span className="note">Delta. Dating and live video matching. 18+.</span>
          <nav className="links">
            <Link href="/terms">Terms</Link>
            <Link href="/privacy">Privacy</Link>
            <Link href="/guidelines">Guidelines</Link>
            <Link href="/contact">Contact</Link>
          </nav>
        </div>
      </footer>
    </>
  );
}
