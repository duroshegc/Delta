export default function FeaturesPage() {
  return (
    <div className="prose">
      <h1>Features</h1>
      <p>Delta is a dating app with live one-to-one video matching on top of a classic swipe feed.</p>
      <div className="grid">
        <article className="card">
          <h3>Profiles</h3>
          <p>Photos, prompts, interests, intent, and location-aware discovery.</p>
        </article>
        <article className="card">
          <h3>Chat</h3>
          <p>Message after a match. Report and block stay one tap away.</p>
        </article>
        <article className="card">
          <h3>Delt tokens</h3>
          <p>Pay for refined calls, super likes, and boosts. Ledger-backed wallet.</p>
        </article>
        <article className="card">
          <h3>Live video</h3>
          <p>Interest pools, join timeout, and billed sessions after both people join.</p>
        </article>
      </div>
    </div>
  );
}
