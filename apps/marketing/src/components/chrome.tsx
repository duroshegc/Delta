import Link from "next/link";
import type { ReactNode } from "react";
import { CTA, EMAIL, OPERATOR } from "@/lib/site";

const links = [
  ["Features", "/features"],
  ["Pricing", "/pricing"],
  ["Safety", "/safety"],
  ["Blog", "/blog"],
];

const footer: [string, string[][]][] = [
  ["Delta", [["Features", "/features"], ["Pricing", "/pricing"], ["Safety", "/safety"], ["Download", "/download"], ["Waitlist", "/waitlist"]]],
  ["Read", [["Why Delta", "/why-delta"], ["Research", "/research"], ["Blog", "/blog"]]],
  ["Rules", [["Community guidelines", "/guidelines"], ["Child safety", "/child-safety"], ["Terms", "/terms"], ["Privacy", "/privacy"]]],
  ["Help", [["Contact", "/contact"], ["Delete account", "/delete-account"]]],
];

export function Logo() {
  return (
    <Link href="/" className="brand">
      <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
        <rect width="32" height="32" rx="9.6" fill="#d42f5a" />
        <path d="M16 8.5 23.5 22.8h-15Z" fill="none" stroke="#fff" strokeWidth="2.9" strokeLinejoin="round" />
      </svg>
      Delta
    </Link>
  );
}

export function Chrome({ children }: { children: ReactNode }) {
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="header">
        <div className="wrap nav">
          <Logo />
          <nav className="links" aria-label="Main">
            {links.map(([label, href]) => (
              <Link key={href} href={href}>{label}</Link>
            ))}
          </nav>
          <Link className="btn btn-rose btn-small" href={CTA.href}>{CTA.label}</Link>
        </div>
      </header>
      <main id="main">{children}</main>
      <footer className="footer">
        <div className="wrap footer-grid">
          <div>
            <Logo />
            <p>For adults, 18 and over.</p>
            <p>Run by {OPERATOR}<br /><a href={`mailto:${EMAIL}`}>{EMAIL}</a></p>
          </div>
          {footer.map(([title, items]) => (
            <nav key={title} aria-label={title}>
              <h2>{title}</h2>
              {items.map(([label, href]) => (
                <Link key={href} href={href}>{label}</Link>
              ))}
            </nav>
          ))}
        </div>
      </footer>
    </>
  );
}
