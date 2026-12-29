import type { Metadata } from "next";
import { Email, Policy } from "@/components/policy";
import { OPERATOR } from "@/lib/site";

export const metadata: Metadata = {
  title: "Child safety standards | Delta",
  description: "Delta's standards against child sexual abuse and exploitation (CSAE).",
};

export default function ChildSafetyPage() {
  return (
    <Policy title="Child safety standards">
      <p>These standards apply to the Delta app on iPhone and Android and to this website, run by {OPERATOR}.</p>
      <h2>Zero tolerance</h2>
      <p>Delta prohibits child sexual abuse and exploitation (CSAE) and child sexual abuse material (CSAM). This includes:</p>
      <ul>
        <li>any sexual image, video, text or drawing of a minor, including AI-generated ones;</li>
        <li>grooming, or trying to meet or talk with a minor for sexual purposes;</li>
        <li>sextortion, trafficking or trading of minors;</li>
        <li>praising, normalising, advertising or linking to any of this.</li>
      </ul>
      <h2>Adults only</h2>
      <p>Members must be 18 or older and enter their date of birth. We close accounts that belong to a minor.</p>
      <h2>How to report</h2>
      <p>In the app, open the person&apos;s profile, your chat or the call, tap Report, and choose &quot;Underage user&quot; or the reason that fits best. Underage reports are treated as critical. Anyone can also write to <Email subject="Child safety" />. Please describe what you saw, and do not send us the images. If a child is in danger, call the police first.</p>
      <h2>What we do</h2>
      <ul>
        <li>We review the report, remove the material and ban the account.</li>
        <li>We report confirmed CSAM to the National Center for Missing &amp; Exploited Children (NCMEC) or the responsible authority in the region, and keep evidence as the law requires.</li>
        <li>We cooperate with the police and follow the child safety laws that apply to us.</li>
      </ul>
      <p>You can also report directly to <a href="https://report.cybertip.org">NCMEC&apos;s CyberTipline</a> or, outside the United States, to <a href="https://www.inhope.org">a hotline in your country</a>.</p>
      <h2>Child safety contact</h2>
      <p>App stores, authorities and the public can reach the person responsible for child safety at Delta at <Email subject="Child safety" />.</p>
    </Policy>
  );
}
