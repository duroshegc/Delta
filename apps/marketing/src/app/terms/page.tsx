import type { Metadata } from "next";
import Link from "next/link";
import { Email, Policy } from "@/components/policy";
import { LEGAL_OWNER, OPERATOR } from "@/lib/site";

export const metadata: Metadata = {
  title: "Terms of service | Delta",
  description: "The rules for using Delta.",
};

export default function TermsPage() {
  return (
    <Policy title="Terms of service">
      <p>These terms are an agreement between you and {OPERATOR}, part of {LEGAL_OWNER} (&quot;we&quot;), which runs Delta. By making an account you accept them. If you do not agree, do not use Delta.</p>

      <h2>Who can use Delta</h2>
      <p>You must be at least 18, allowed to use Delta by law, and not banned from it before. Give true details, use one account, and keep your password to yourself.</p>

      <h2>How to behave</h2>
      <p>
        Follow the <Link href="/guidelines">community guidelines</Link> and
        the <Link href="/child-safety">child safety standards</Link>. We have no tolerance for objectionable content or
        abusive people. We may review and remove content, end calls, and restrict, suspend or ban accounts. If your
        account is closed, you can appeal in the app or by writing to us.
      </p>

      <h2>Calls</h2>
      <ul>
        <li>You choose who you talk to. A call with someone new starts only when both of you have said hello, now or at a time you agreed on. Nobody has to answer, and anyone can leave at any moment.</li>
        <li>Nudity is not allowed on calls. To use your camera on a call, you agree that your phone checks it for nudity, as our <Link href="/privacy">privacy policy</Link> explains. A person on our team decides what happens, and you can appeal.</li>
        <li>The app shows how many free calls you have left and, before you say hello, when a call costs delts. You pay only if you both join the call.</li>
      </ul>

      <h2>Your content</h2>
      <p>Your photos, videos and texts stay yours. You allow us to store, resize, review and show them, only to run Delta and keep it safe, until you delete them. Post only what you have the right to post. Never record or share someone&apos;s call or messages without their permission, except as evidence in a report to us.</p>

      <h2>Delts</h2>
      <ul>
        <li>Delts pay for features inside Delta. They are not money and cannot be sold, transferred or exchanged for cash.</li>
        <li>The app shows the price before you buy or spend.</li>
        <li>Apple or Google takes the payment, and their refund rules apply. This does not limit refund rights that the law gives you.</li>
        <li>When a store refunds delts or a plan, we take back what came with it. If you already spent those delts, your balance goes below zero, and features that cost delts wait until it is made up.</li>
        <li>Unused delts are lost when you delete your account, or when we close it for breaking these terms, unless the law says otherwise.</li>
      </ul>

      <h2>Delta Plus and Delta Pro</h2>
      <ul>
        <li>These are monthly subscriptions. The app shows what each includes and the price before you buy. A lower price for the first month is for new subscribers.</li>
        <li>A plan renews every month at the full price until you cancel in the App Store or Google Play, at least 24 hours before the month ends. You keep the plan until the end of the month you paid for.</li>
        <li>Deleting the app or your Delta account does not cancel a subscription. Cancel it in the store first.</li>
      </ul>

      <h2>Meeting people</h2>
      <p>We do not run criminal background checks, and a verified badge only means that someone&apos;s video matched their photos. You are responsible for how you deal with other members. Read our <Link href="/safety">safety advice</Link>. In an emergency, call your local emergency number.</p>

      <h2>Ending the agreement</h2>
      <p>You can <Link href="/delete-account">delete your account</Link> at any time. We may change or stop Delta, and will give notice where we reasonably can.</p>

      <h2>Our responsibility</h2>
      <p>We provide Delta as it is and cannot promise that it always works, that you will find a match, or how members behave. As far as the law allows, we are not liable for indirect losses or for what members do. Nothing here limits liability or consumer rights that the law does not let us limit.</p>

      <h2>App stores</h2>
      <p>If you got Delta from Apple&apos;s App Store, Apple&apos;s <a href="https://www.apple.com/legal/internet-services/itunes/dev/stdeula/">standard licence agreement</a> also applies. Apple and Google are not part of these terms and are not responsible for Delta or its support.</p>

      <h2>Changes and contact</h2>
      <p>If we make important changes, we will tell you in the app or by email before they apply. Our <Link href="/privacy">privacy policy</Link> explains how we use your data. Contact: <Email subject="Terms" />.</p>
    </Policy>
  );
}
