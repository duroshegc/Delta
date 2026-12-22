import Link from "next/link";

export default function HomePage() {
  return (
    <>
      <section className="hero">
        <p className="note">Live video dating</p>
        <h1>Meet someone new, right now.</h1>
        <p className="lede">
          Delta pairs profile discovery with one-to-one live video. Swipe with intent, then talk face to face when
          the match is right.
        </p>
        <div className="cta-row">
          <Link className="btn btn-primary" href="/download">
            Get the app
          </Link>
          <Link className="btn btn-ghost" href="/waitlist">
            Join the waitlist
          </Link>
        </div>
      </section>
      <section className="grid">
        <article className="card">
          <h3>Discovery</h3>
          <p>Filter by intent, interests, and distance. Like, super like, and match.</p>
        </article>
        <article className="card">
          <h3>Live match</h3>
          <p>Enter a pool, wait a short time, and join a private LiveKit room.</p>
        </article>
        <article className="card">
          <h3>Safety first</h3>
          <p>Report, block, verification, and a human moderation queue.</p>
        </article>
      </section>
    </>
  );
}
