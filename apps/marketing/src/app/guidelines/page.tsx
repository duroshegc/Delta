import type { Metadata } from "next";
import Link from "next/link";
import { Email, Policy } from "@/components/policy";

export const metadata: Metadata = {
  title: "Community guidelines | Delta",
  description: "What is and is not allowed on Delta.",
};

export default function GuidelinesPage() {
  return (
    <Policy title="Community guidelines">
      <p>These rules apply to profiles, messages and live calls.</p>
      <h2>Not allowed</h2>
      <ul>
        <li>Anyone under 18, and any sexual content or behaviour involving a minor. See our <Link href="/child-safety">child safety standards</Link>.</li>
        <li>Nudity, sexual acts or pornography, in photos and on calls.</li>
        <li>Harassment, threats, hate, violence or pressure of any kind.</li>
        <li>Sharing intimate images or recording a call without permission.</li>
        <li>Asking for money, scams, spam, advertising or commercial broadcasting.</li>
        <li>Offering or asking for sexual services.</li>
        <li>Pretending to be someone else, or using photos that are not yours.</li>
        <li>Anything illegal.</li>
      </ul>
      <h2>Reporting and blocking</h2>
      <p>You can report and block someone from their profile, a chat or a call. Blocking works at once. We aim to review reports within 24 hours, and the person is not told who reported them. Without the app, write to <Email subject="Report" />.</p>
      <h2>Calls need a yes</h2>
      <p>A call with someone new starts only when both people have said hello. Take a no, or no answer, as a no. Do not pressure anyone to talk, to stay on a call or to turn on their camera.</p>
      <h2>Nudity on calls</h2>
      <p>Once you agree, your phone checks your own camera for nudity during calls. Without your agreement, your camera stays off. If it may have found some, our safety team gets one picture. A person looks at it and decides, so nobody is punished by a machine. Calls are not recorded.</p>
      <h2>What happens then</h2>
      <p>Profile photos are only shown to others after we approve them. We remove content that breaks these rules, and warn, restrict, suspend or ban the person. Serious cases go to the police or other authorities. If you think we got it wrong, you can appeal.</p>
    </Policy>
  );
}
