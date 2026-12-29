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
            <p>Delta starts with what you both love. Say hello face to face, on a private video call, when it feels right.</p>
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
            <p>We call it Power Hour. Everyone who feels like talking shows up at the same time, so you wait less. The app shows when it starts where you are.</p>
          </div>
        </div>
      </section>

      <section className="wrap safety">
        <h2>You decide who stays.</h2>
        <ul>
          <li><strong>Leave in one tap.</strong> End a call, block or report from the call itself. You owe no one a reason.</li>
          <li><strong>See who is verified.</strong> Verified members filmed a short video that a person on our team compared with their photos.</li>
          <li><strong>Photos are checked first.</strong> Our team approves every profile photo before others see it.</li>
          <li><strong>Calls stay yours.</strong> They are between two people, and we do not record them.</li>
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
            <div><dt>Call about a shared interest</dt><dd>10 delts</dd></div>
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
