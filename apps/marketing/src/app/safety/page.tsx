import type { Metadata } from "next";
import Link from "next/link";
import { Email } from "@/components/policy";

export const metadata: Metadata = {
  title: "Safety | Delta",
  description: "You choose who you talk to. How Delta keeps members safe, and how to look after yourself.",
};

export default function SafetyPage() {
  return (
    <div className="wrap prose">
      <h1>Safety</h1>
      <p>Delta is for adults only. You choose who you talk to, and they choose you. Calls are between two people, and we do not record them.</p>
      <h2>Before a call</h2>
      <ul>
        <li>You both see the other&apos;s name, photos and age first. Nobody is connected at random.</li>
        <li>A call with someone new starts only when you have both said hello, even if you agreed on a time earlier.</li>
        <li>You can always say no to a hello or an invitation. We do not tell the other person that you did.</li>
        <li>You can switch off invitations to calls in Settings.</li>
      </ul>
      <h2>What we do</h2>
      <ul>
        <li>You can block and report from a chat, a profile and a live call.</li>
        <li>Our team approves profile photos before others see them, and reviews reports.</li>
        <li>Verified members filmed a video that our team compared with their photos. Members who are not verified have limits, and you can see that they are not verified.</li>
        <li>Nudity is not allowed on calls. Once you agree, your phone checks your own camera for it. If it may have found some, one picture goes to our safety team, and a person decides. <Link href="/privacy">How we handle that picture</Link>.</li>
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
