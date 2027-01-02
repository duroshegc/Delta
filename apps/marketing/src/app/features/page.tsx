import type { Metadata } from "next";
import Link from "next/link";
import { CTA } from "@/lib/site";

export const metadata: Metadata = {
  title: "Features | Delta",
  description: "See who is ready to talk, choose who you say hello to, or agree on a time. How Delta works.",
};

const features = [
  ["rose", "Discover", "Profiles that give you something to say", "Photos, interests, languages and answers to small questions. Filter by age, distance and what people are looking for. Like, pass, or send a Super Like so that they notice you."],
  ["violet", "Call", "Live video with someone you chose", "See who is ready to talk, with their name, photos, age and interests, and say hello to the one you like. The call starts when they say hello back. Nobody is connected at random. If you get along, both tap Add."],
  ["violet", "Later", "Find a time that suits you both", "They are not around right now? Invite them to a call and agree on a time in the next two weeks. Delta reminds you both, and the call starts once you have both said hello."],
  ["rose", "Chat", "Matches who already know your voice", "Once you match, messages and video calls are free for as long as you both like. Block and report are always one tap away."],
  ["violet", "Power Hour", "An hour a day when calls are free", "More people are around at the same time, so there are more to choose from. We can remind you before it starts, or leave you in peace."],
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
