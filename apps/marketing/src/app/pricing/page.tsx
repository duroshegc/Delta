const packages = [
  ["40 delts", "Enough for 4 refined calls."],
  ["110 delts", "100 delts plus 10 bonus delts."],
  ["275 delts", "250 delts plus 25 bonus delts."],
  ["700 delts", "600 delts plus 100 bonus delts."],
  ["2,000 delts", "Enough for 200 refined calls."],
];

const prices = [
  ["Surprise calls", "5 free a day, 10 on your first day, then 3 delts each"],
  ["Answering a surprise call", "Free, whenever you choose to be open to them"],
  ["Refined calls, with filters and shared interests", "10 delts, only when both people join"],
  ["Messages and calls with your matches", "Free"],
  ["Likes", "20 free a day, 30 at the weekend, 5 until you are verified. 10 more for 5 delts"],
  ["Super Like", "3 delts"],
  ["Undo a pass", "2 delts"],
  ["See who liked you", "10 delts for 24 hours"],
  ["Advanced filters", "10 delts for 7 days"],
  ["Profile boost", "15 delts for 30 minutes"],
  ["Travel Mode", "20 delts for 7 days, with unlimited city changes"],
];

const plans = [
  ["Delta Plus, $3.99 a month", "Your first month is half price. Twice the likes, see everyone who liked you, undo as often as you like, and advanced filters."],
  ["Delta Pro, $7.99 a month", "Your first month is half price. Everything in Plus with four times the likes, 100 delts every month, a free Boost every week, and Travel Mode."],
];

export default function PricingPage() {
  return (
    <div className="prose">
      <h1>Delt tokens</h1>
      <p>You start with 30 free delts and get up to 10 more every week, while you have fewer than 30 free ones. Delts you buy do not expire, and buying them never renews by itself.</p>
      <h2>Power Hour</h2>
      <p>Once a day, every surprise and refined call is free for an hour. No delts needed. The app shows when it starts where you are.</p>
      <h2>What things cost</h2>
      <ul>
        {prices.map(([name, price]) => (
          <li key={name}><strong>{name}:</strong> {price}</li>
        ))}
      </ul>
      <h2>Delta Plus and Pro</h2>
      <div className="grid">
        {plans.map(([name, detail]) => (
          <article className="card" key={name}>
            <h3>{name}</h3>
            <p>{detail}</p>
          </article>
        ))}
      </div>
      <p className="note">Plans renew every month until you cancel in the App Store or Google Play. More likes and Boost start once you are verified.</p>
      <h2>Packages</h2>
      <div className="grid">
        {packages.map(([name, detail]) => (
          <article className="card" key={name}>
            <h3>{name}</h3>
            <p>{detail}</p>
          </article>
        ))}
      </div>
      <p className="note">Exact prices are set in the App Store and Google Play listings.</p>
    </div>
  );
}
