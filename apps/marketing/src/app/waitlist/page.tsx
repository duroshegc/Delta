import type { Metadata } from "next";
import { WaitlistForm } from "@/components/waitlist-form";

export const metadata: Metadata = { title: "Waitlist | Delta", description: "Hear from us when Delta opens where you live." };

export default function WaitlistPage() {
  return (
    <div className="wrap page split">
      <div>
        <h1>Be there on the first evening.</h1>
        <p className="lede">Leave your email address. We will write once, when Delta opens where you live.</p>
      </div>
      <WaitlistForm />
    </div>
  );
}
