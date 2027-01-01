import type { Metadata } from "next";
import Link from "next/link";
import { Email, Policy } from "@/components/policy";
import { LEGAL_OWNER, OPERATOR } from "@/lib/site";

export const metadata: Metadata = {
  title: "Privacy policy | Delta",
  description: "What Delta collects, why, who receives it, how long we keep it and how to delete it.",
};

export default function PrivacyPage() {
  return (
    <Policy title="Privacy policy">
      <p>
        Delta is a dating and live video app for adults, on iPhone, Android and this website. It is run by {OPERATOR}, part of {LEGAL_OWNER}
        {" "}(&quot;we&quot;), which is responsible for your personal data. Questions and requests: <Email subject="Privacy" />.
      </p>

      <h2>What we collect</h2>
      <p>You give us:</p>
      <ul>
        <li><strong>Account:</strong> name, email address and password. We store the password only as a hash, which we cannot read.</li>
        <li><strong>Profile:</strong> date of birth, gender, who you want to meet, bio, answers to prompts, interests, languages, city and country, and travel destination. Who you want to meet can reveal your sexual orientation. You choose to share it so that we can suggest people.</li>
        <li><strong>Photos and videos:</strong> profile photos, a verification video if you make one, and clips you attach to a report. Photos and voice messages you send in a chat. We remove the location and camera details from photos.</li>
        <li><strong>What you do with others:</strong> messages, comments on photos, reactions, when you read a message, likes, passes, matches, blocks, reports and appeals. On which days and at which hours you use Delta, for 100 days.</li>
        <li><strong>Waitlist:</strong> email address, and your name and region if you enter them.</li>
      </ul>
      <p>The app collects:</p>
      <ul>
        <li><strong>Location:</strong> with your permission, your position, for suggestions and at the start of a refined live search. Free surprise calls do not need it. We never send your coordinates to other members. They can see your city, and your distance unless you hide it in Settings.</li>
        <li><strong>Calls:</strong> who took part, when, how long and what it cost. We do not record calls.</li>
        <li><strong>Purchases:</strong> what you bought, your delts balance, your plan and when it renews, and refunds. Apple or Google takes the payment. We never see your card.</li>
        <li><strong>Usage data, only if you allow it:</strong> which screens and features of the app you use, your kind of phone, language and approximate region, with a random number for the installation. It never includes your name, photos, messages, interests or who you talk to.</li>
        <li><strong>Crash reports:</strong> what went wrong in the app, on what kind of phone and version, with a random number for the installation. You can switch them off in Settings.</li>
        <li><strong>Phone and use:</strong> an identifier for notifications if you allow them, your time zone, a random number that the app makes for your phone, the days you use the app, your IP address and server logs.</li>
      </ul>
      <p>The app asks before it uses your camera, microphone, photos, location or notifications. We do not use advertising identifiers or track you across other companies&apos; apps and websites.</p>

      <h2>What we use it for</h2>
      <ul>
        <li><strong>To run Delta:</strong> your account, profile, matches, chats, calls, purchases, notifications and support.</li>
        <li><strong>To suggest people:</strong> we use interests, languages, location, likes, passes, matches, recent activity, patterns among members who liked some of the same people, whether chats started, which suggested first message was sent and whether it was answered, the topics you pick for a call, call length, blocks and reports. We do not use the content of messages or your spending, except that a Boost shows the buyer&apos;s profile to more people while it lasts. Once a day we use the same information to pick two verified members for each other, and show each of them to the other first. We also learn which of your photos gets the most likes, and show it first on your card. You can switch that off in Settings.</li>
        <li><strong>To remind you at a good time:</strong> we use the hours at which you usually open Delta to choose when to send a Power Hour reminder. You can switch these reminders off in Settings.</li>
        <li><strong>To keep people safe:</strong> our team reviews profile photos, verification videos, reports and appeals. We look at photos and voice messages from a chat only if someone in it reports the other. A comment on a photo is only for the person in it, and our team sees it if that person reports you.</li>
        <li><strong>To prevent scams and fake profiles:</strong> we automatically check messages and comments on photos from the last 30 days for signs such as asking for money, moving to another app early on or sending the same text to many people. We count reports, blocks and very short calls, look for activity that is very different from other members, such as liking or writing to far more people or being active around the clock, and compare pictures, not faces, to find the same photo on another account. If someone shows several signs, a person on our team looks at them and sees the messages that counted. Nobody loses their account through this check alone.</li>
        <li><strong>To improve Delta:</strong> we use usage data to see what works, and crash reports to fix errors.</li>
        <li><strong>To meet legal duties.</strong></li>
      </ul>
      <p>
        Where the law asks for a legal basis, we rely on our contract with you to run the service, on your consent for
        location, notifications, usage data, verification videos and sensitive profile details, on our legitimate interest in
        safety and in improving Delta, and on legal obligations.
      </p>

      <h2>Verification</h2>
      <p>
        You film a short video without sound, and a person on our team compares it with your profile photos. We do not use
        face recognition. Your phone itself looks for each move you make, such as a turned head or raised fingers, so it
        knows when to show the next one. That happens on your phone while you film: the positions it finds are not kept,
        not sent to us and not used to recognize you. Other members never see the video, and we delete it after the
        check. Until you are verified, some features are limited and others can see that you are not verified.
      </p>

      <h2>Who receives it</h2>
      <p>Other members see your profile and what you send them. These companies process data for us:</p>
      <ul>
        <li>MongoDB Atlas and Upstash: database and temporary data</li>
        <li>MEGA: photos, videos and voice messages</li>
        <li>LiveKit: live video and sound during a call</li>
        <li>Cloudflare: secure connections to our servers</li>
        <li>Google Firebase: notifications, which never contain the text of messages, and crash reports</li>
        <li>Google Analytics: usage data, if you allow it, without advertising features</li>
        <li>Zoho: emails from us</li>
        <li>Apple and Google: purchases</li>
      </ul>
      <p>
        We require companies that process data for us to protect it at least as well as this policy and Apple&apos;s and
        Google&apos;s rules demand, and to use it only for the work we give them. We share data with authorities when the
        law requires it, or to protect someone from serious harm, including reports of <Link href="/child-safety">child sexual abuse</Link>.
        We do not sell personal data or share it for advertising.
      </p>
      <p>Data is processed in the United States and in other countries where these companies work. Where the law requires it, we use safeguards such as standard contractual clauses.</p>

      <h2>How long we keep it</h2>
      <ul>
        <li>Account, profile, photos, messages, likes and matches: until you delete them or your account. Passes: 30 days.</li>
        <li>Messages you unsend: they disappear from the chat at once. We keep them for up to 30 days, or as long as a report about the chat, so that people cannot hide abuse.</li>
        <li>Verification video: until the check is done.</li>
        <li>Which profiles we showed you: 60 days. The days you used the app: 100 days.</li>
        <li>The random number for your phone: one year after you last used it. On reports you made, as long as the report.</li>
        <li>Notification identifier: until you sign out.</li>
        <li>That you are open to surprise calls: until that period ends or you stop.</li>
        <li>Usage data: up to 14 months. Crash reports: 90 days.</li>
        <li>Server logs: for a short time, until newer entries replace them.</li>
        <li>Waitlist: until you ask us to remove you, or we no longer need it.</li>
      </ul>

      <h2>Deleting your account</h2>
      <p>
        In the app, open Settings and tap Delete account. Without the app, use our <Link href="/delete-account">account deletion page</Link>,
        which also lists the little that we keep.
      </p>

      <h2>Your choices and rights</h2>
      <ul>
        <li>Change your profile, email address and privacy settings in the app at any time.</li>
        <li>Withdraw consent for location, camera, microphone, photos or notifications in your phone&apos;s settings, and for usage data in Delta&apos;s Settings. Remove a profile detail to stop us using it.</li>
        <li>Depending on where you live, you can ask for a copy of your data, correction, deletion or a limit on its use, or object to its use. Write to <Email subject="Privacy request" />. We may check that the account is yours, and we answer within 30 days. We never treat you worse for asking.</li>
        <li>You can complain to the data protection authority where you live.</li>
      </ul>

      <h2>Security</h2>
      <p>Connections are encrypted, verification videos and report evidence are private files, and only staff who need data can open it. No system is perfectly safe. If a breach affects you, we will tell you as the law requires.</p>

      <h2>Adults only</h2>
      <p>Delta is for people aged 18 and over. We do not knowingly collect data from anyone younger, and we delete such accounts. Tell us at <Email subject="Underage account" /> if you think a member is under 18.</p>

      <h2>Changes</h2>
      <p>We will update this page when something changes, and tell you in the app or by email if the change is important.</p>
    </Policy>
  );
}
