"use client";

import Link from "next/link";
import { useState } from "react";
import { Person, type Look } from "./person";

const you: Look = { skin: "#e8b490", shade: "#d0926c", hair: "#5a3524", top: "#fff", style: "short" };

const calls: { topic: string; name: string; age: number; place: string; opener: string; backdrop: string; look: Look }[] = [
  {
    topic: "Cooking", name: "Maya", age: 29, place: "Lisbon",
    opener: "So what do you cook when nobody is watching?",
    backdrop: "linear-gradient(170deg, #f9c767, #e08a3c)",
    look: { skin: "#9c6242", shade: "#7e4a30", hair: "#2a1512", top: "#d42f5a", style: "curls" },
  },
  {
    topic: "Climbing", name: "Jonas", age: 31, place: "Oslo",
    opener: "Be honest. Have you ever cried on a wall?",
    backdrop: "linear-gradient(170deg, #b9c8f0, #5d76bd)",
    look: { skin: "#f2c6a5", shade: "#dba17c", hair: "#a4542a", top: "#241019", style: "short", beard: true },
  },
  {
    topic: "Old films", name: "Hana", age: 27, place: "Berlin",
    opener: "Which film do you make everyone watch?",
    backdrop: "linear-gradient(170deg, #f4b3c2, #c9527a)",
    look: { skin: "#f3cfae", shade: "#dca983", hair: "#241019", top: "#f3a93c", style: "bob", glasses: true },
  },
  {
    topic: "Live music", name: "Inês", age: 34, place: "Porto",
    opener: "First concert. No lying, please.",
    backdrop: "linear-gradient(170deg, #c6b3f7, #6b42d3)",
    look: { skin: "#d79a72", shade: "#ba7a53", hair: "#4a2417", top: "#fbe3ea", style: "bun" },
  },
];

export function CallDemo() {
  const [index, setIndex] = useState(0);
  const [added, setAdded] = useState(false);
  const call = calls[index];
  const pick = (next: number) => {
    setIndex(next);
    setAdded(false);
  };

  return (
    <div className="demo">
      <fieldset className="topics">
        <legend>Pick something you love</legend>
        {calls.map(({ topic }, i) => (
          <label key={topic}>
            <input type="radio" name="topic" checked={i === index} onChange={() => pick(i)} />
            <span>{topic}</span>
          </label>
        ))}
      </fieldset>

      <div className="stage" style={{ background: call.backdrop }}>
        <div className="stage-person" key={call.name}><Person look={call.look} /></div>
        <div className="stage-top">
          <strong>{call.name}, {call.age}</strong>
          <span>{call.place}</span>
          <span className="shared">You both love {call.topic.toLowerCase()}</span>
        </div>
        <div className="stage-you"><Person look={you} /></div>
        <div className="stage-bottom" aria-live="polite">
          {added ? (
            <div className="match">
              <strong>{call.name} added you too.</strong>
              <span>You are a match. Now you can chat, and call each other for free.</span>
              <Link href="/waitlist">Join the waitlist</Link>
            </div>
          ) : (
            <>
              <p className="bubble" key={call.opener}>{call.opener}</p>
              <div className="controls">
                <button type="button" onClick={() => pick((index + 1) % calls.length)}>Skip</button>
                <button type="button" className="add" onClick={() => setAdded(true)}>Add {call.name}</button>
              </div>
            </>
          )}
        </div>
      </div>
      <p className="demo-note">An example. These people are drawings, not members.</p>
    </div>
  );
}
