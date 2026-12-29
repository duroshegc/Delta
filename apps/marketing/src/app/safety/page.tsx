import type { Metadata } from "next";
import Link from "next/link";
import { Email } from "@/components/policy";

export const metadata: Metadata = {
  title: "Safety | Delta",
  description: "How Delta keeps members safe, and how to look after yourself.",
};

export default function SafetyPage() {
  return (
    <div className="wrap prose">
      <h1>Safety</h1>
      <p>Delta is for adults only. Live video is between two people, and we do not record it.</p>
      <h2>What we do</h2>
      <ul>
        <li>You can block and report from a chat, a profile and a live call.</li>
        <li>Our team approves profile photos before others see them, and reviews reports.</li>
        <li>Verified members filmed a video that our team compared with their photos. Members who are not verified have limits, and you can see that they are not verified.</li>
        <li>We look for signs of scams and fake profiles.</li>
      </ul>
      <h2>Look after yourself</h2>
      <ul>
        <li>Never send money or gift cards, or share bank details or codes.</li>
        <li>Keep your address, workplace and full name to yourself at first.</li>
        <li>Meet in a public place, tell a friend, and arrange your own way home.</li>
        <li>Leave a call or a date whenever you want to. You owe no one a reason.</li>
      </ul>
      <h2>Need help?</h2>
      <p>In danger, call your local emergency number first. Then report the person in the app or write to <Email subject="Safety" />.</p>
      <p>
        More: <Link href="/child-safety">child safety standards</Link> and <Link href="/guidelines">community guidelines</Link>.
      </p>
    </div>
  );
}
