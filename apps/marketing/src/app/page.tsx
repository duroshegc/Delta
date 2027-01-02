import Link from "next/link";
import { CallDemo } from "@/components/call-demo";
import { PowerHour } from "@/components/power-hour";
import { WaitlistForm } from "@/components/waitlist-form";
import { CTA } from "@/lib/site";

export default function HomePage() {
  return (
    <>
      <section className="hero">
        <div className="wrap hero-grid">
          <div className="hero-text">
            <h1>Meet someone who gets you.</h1>
            <p>See who loves what you love, and say hello to the one you like. When they say hello back, you meet on a private video call.</p>
            <Link className="btn btn-white" href={CTA.href}>{CTA.label}</Link>
          </div>
          <CallDemo />
        </div>
      </section>

      <section className="wrap split">
        <div>
          <h2>Ten minutes of talking beats two weeks of typing.</h2>
          <p>You can hear if someone is funny. You can see if they are who they say. Look through profiles, like the ones you mean, and call your matches whenever you both want to. Calls and messages with a match are free.</p>
          <Link className="more" href="/features">See how Delta works</Link>
        </div>
        <div className="chat" role="img" aria-label="Example chat that ends in a video call">
          <p>What does your perfect Sunday look like?</p>
          <p className="mine">A long walk, then a longer lunch.</p>
          <p>I know just the place.</p>
          <p className="mine">Tell me on a call?</p>
          <p className="ring">Video call, 24 minutes</p>
        </div>
      </section>

      <section className="live">
        <div className="wrap split">
          <PowerHour />
          <div>
            <h2>Once a day, every call is free for an hour.</h2>
            <p>We call it Power Hour. More people are ready to talk at the same time, so there are more to choose from. The app shows when it starts where you are.</p>
          </div>
        </div>
      </section>

      <section className="wrap safety">
        <h2>You decide who you talk to.</h2>
        <ul>
          <li><strong>No call without two yeses.</strong> You both see who the other is, and a call starts only when you have both said hello.</li>
          <li><strong>Now, or later.</strong> They are not around? Invite them to a call and agree on a time. We remind you both.</li>
          <li><strong>Leave in one tap.</strong> End a call, block or report from the call itself. You owe no one a reason.</li>
          <li><strong>See who is verified.</strong> Verified members filmed a short video that a person on our team compared with their photos.</li>
          <li><strong>Photos are checked first.</strong> Our team approves every profile photo before others see it.</li>
          <li><strong>Calls stay yours.</strong> They are between two people, and we do not record them. Nudity is not allowed, and your phone checks your own camera for it.</li>
        </ul>
        <Link className="more" href="/safety">Read about safety</Link>
      </section>

      <section className="delts">
        <div className="wrap split">
          <div>
            <h2>Free to start. More if you want it.</h2>
            <p>Extras cost delts, the coins inside Delta. You start with 30 and get up to 10 more every week. If you use Delta often, Delta Plus and Pro are monthly plans from $3.99.</p>
            <Link className="more" href="/pricing">See what things cost</Link>
          </div>
          <dl className="costs">
            <div><dt>Messages and calls with matches</dt><dd>Free</dd></div>
            <div><dt>20 likes a day once verified</dt><dd>Free</dd></div>
            <div><dt>5 calls a day with someone new</dt><dd>Free</dd></div>
            <div><dt>Super Like</dt><dd>3 delts</dd></div>
            <div><dt>Delta Plus, first month $1.99</dt><dd>$3.99 a month</dd></div>
          </dl>
        </div>
      </section>

      <section className="wrap split join">
        <div>
          <h2>Be there on the first evening.</h2>
          <p>Leave your email address. We will write once, when Delta opens where you live.</p>
        </div>
        <WaitlistForm />
      </section>
    </>
  );
}
