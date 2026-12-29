import type { Metadata } from "next";
import Link from "next/link";
import { CTA } from "@/lib/site";

export const metadata: Metadata = {
  title: "Features | Delta",
  description: "Profiles, shared interests, private video calls and chat. How Delta works.",
};

const features = [
  ["rose", "Discover", "Profiles that give you something to say", "Photos, interests, languages and answers to small questions. Filter by age, distance and what people are looking for. Like, pass, or send a Super Like so that they notice you."],
  ["violet", "Call", "Live video with one other person", "Choose the interests you want to talk about, and Delta finds someone who shares them. If you like each other, both tap Add. If not, skip, and nobody has to explain."],
  ["rose", "Chat", "Matches who already know your voice", "Once you match, messages and video calls are free for as long as you both like. Block and report are always one tap away."],
  ["violet", "Power Hour", "An hour a day when calls are free", "More people are around at the same time, so you wait less. We can remind you before it starts, or leave you in peace."],
  ["gold", "Travel Mode", "Meet people before you land", "Set your next city and appear there as visiting. Your real location stays as it was."],
  ["gold", "Boost", "Be seen by more people for half an hour", "Useful on a quiet evening. Pay with delts, or get one free every week with Delta Pro."],
];

export default function FeaturesPage() {
  return (
    <div className="wrap page">
      <h1>From a shared interest to a face you know.</h1>
      <div className="features">
        {features.map(([tone, name, title, text]) => (
          <article key={name} className={`feature ${tone}`}>
            <h2>{name}</h2>
            <div>
              <h3>{title}</h3>
              <p>{text}</p>
            </div>
          </article>
        ))}
      </div>
      <Link className="btn btn-rose" href={CTA.href}>{CTA.label}</Link>
    </div>
  );
}
