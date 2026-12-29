import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Pricing | Delta",
  description: "Delta is free to start. What delts are, what things cost, and what Delta Plus and Pro include.",
};

const free = [
  ["Messages and calls with your matches", "Always"],
  ["Likes", "20 a day, 30 at the weekend, 5 until you are verified"],
  ["Surprise calls", "5 a day, 10 on your first day"],
  ["Answering a surprise call", "Always, when you choose to be open to them"],
  ["Every call in Power Hour", "One hour a day"],
];

const paid = [
  ["Undo a pass", "2", ""],
  ["Super Like", "3", ""],
  ["One more surprise call", "3", ""],
  ["10 more likes", "5", ""],
  ["Call with filters and shared interests", "10", "only when both people join"],
  ["See who liked you", "10", "for 24 hours"],
  ["Advanced filters", "10", "for 7 days"],
  ["Boost", "15", "for 30 minutes"],
  ["Travel Mode", "20", "for 7 days, any number of cities"],
];

const packages = [
  ["40", ""],
  ["110", "10 of them a bonus"],
  ["275", "25 of them a bonus"],
  ["700", "100 of them a bonus"],
  ["2,000", ""],
];

const plans = [
  {
    name: "Delta Plus", price: "$3.99", first: "$1.99",
    includes: ["Twice the free likes, every day", "See everyone who liked you", "Undo as often as you like", "Advanced filters"],
  },
  {
    name: "Delta Pro", price: "$7.99", first: "$3.99",
    includes: ["Everything in Plus, with four times the likes", "100 delts with every payment", "A free Boost every week", "Travel Mode, in any city"],
  },
];

export default function PricingPage() {
  return (
    <div className="wrap page">
      <h1>Free to start.<br />More if you want it.</h1>
      <p className="lede">Meeting people is free. Pay for a single extra with delts, or get a monthly plan if you use Delta often.</p>
      <div className="price-grid">
        <section>
          <h2>Free</h2>
          <dl className="costs plain">
            {free.map(([name, detail]) => <div key={name}><dt>{name}</dt><dd>{detail}</dd></div>)}
          </dl>
        </section>
        <section>
          <h2>With delts</h2>
          <dl className="costs">
            {paid.map(([name, cost, detail]) => (
              <div key={name}><dt>{name}{detail ? <small>{detail}</small> : null}</dt><dd>{cost} delts</dd></div>
            ))}
          </dl>
        </section>
      </div>
      <h2>Monthly plans</h2>
      <div className="plans">
        {plans.map(({ name, price, first, includes }) => (
          <section key={name}>
            <h3>{name}</h3>
            <p><strong>{price}</strong> a month</p>
            <p>First month {first}</p>
            <ul>{includes.map((line) => <li key={line}>{line}</li>)}</ul>
          </section>
        ))}
      </div>
      <p className="note">Prices in US dollars. A plan renews every month at the full price until you cancel in the App Store or Google Play. The lower first month is for new subscribers. More likes and Boost start once you are verified.</p>
      <h2>Delts</h2>
      <p className="between">You start with 30 free delts and get up to 10 more every week while you have fewer than 30. Delts you buy do not expire, and buying them never renews by itself.</p>
      <ul className="packs">
        {packages.map(([count, detail]) => <li key={count}><strong>{count}</strong> delts{detail ? <small>{detail}</small> : null}</li>)}
      </ul>
      <p className="note">The app shows the price in your currency before you buy. Apple or Google takes the payment.</p>
    </div>
  );
}
