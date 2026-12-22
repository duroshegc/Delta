export default function PricingPage() {
  return (
    <div className="prose">
      <h1>Delt tokens</h1>
      <p>Core discovery and matching are free. Live video and extras use Delt, purchased in the iOS and Android stores.</p>
      <div className="grid">
        <article className="card">
          <h3>100 Delt</h3>
          <p>Entry pack for a few live sessions or super likes.</p>
        </article>
        <article className="card">
          <h3>300 Delt</h3>
          <p>Most common pack, with a small bonus.</p>
        </article>
        <article className="card">
          <h3>700+ Delt</h3>
          <p>Larger packs for frequent live matching.</p>
        </article>
      </div>
      <p className="note">Exact prices are set in the App Store and Google Play listings.</p>
    </div>
  );
}
