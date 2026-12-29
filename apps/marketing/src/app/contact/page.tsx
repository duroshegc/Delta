import type { Metadata } from "next";
import Link from "next/link";
import { Email } from "@/components/policy";
import { OPERATOR } from "@/lib/site";

export const metadata: Metadata = { title: "Contact | Delta", description: "How to reach Delta." };

export default function ContactPage() {
  return (
    <div className="wrap prose">
      <h1>Contact</h1>
      <p>Delta is run by {OPERATOR}. For help, privacy, safety and press, write to <Email />.</p>
      <ul>
        <li>To report someone, use Report in the app or <Email subject="Report" />.</li>
        <li>For anything about a child, see our <Link href="/child-safety">child safety standards</Link>.</li>
        <li>You can <Link href="/delete-account">delete your account</Link> without writing to us.</li>
      </ul>
      <p>In danger, call your local emergency number first.</p>
    </div>
  );
}
