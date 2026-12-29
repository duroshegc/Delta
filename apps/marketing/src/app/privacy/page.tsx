export default function PrivacyPage() {
  return (
    <div className="prose">
      <h1>Privacy policy</h1>
      <p className="note">Product draft. Not a lawyer-signed contract.</p>
      <p>We collect account data (email, password hash), profile data (photos, bio, interests, languages, approximate location), the days you use the app, wallet ledger entries, and live-session metadata (who joined, duration, billing).</p>
      <p>We rank discovery suggestions using interests, languages, likes, passes, matches and recent activity. For discovery, shared-interest calls and new matches, we also consider patterns among members who liked some of the same people. We use whether a conversation started and the topics you select for a call. For 60 days we keep which profiles we showed you and whether you liked or passed on them, to learn which suggestions work. To judge that, we also use whether both people wrote in a chat, how long calls lasted, who was added or skipped after a call, blocks, reports and the days people come back. We do not use message content, call recordings or spending to rank people, except that a Boost shows the profile of the person who bought it to more people while it lasts.</p>
      <p>If you verify your profile, you film a short video without sound, and a person on our team compares it with your profile photos. We do not use face recognition. Other members never see the video, and we delete it after the check. Until you are verified, some features are limited and others can see that you are not verified yet.</p>
      <p>If you allow notifications, we keep an identifier for your phone so that we can send them. It is removed when you sign out. Notifications do not contain the text of messages.</p>
      <p>With permission, we update your approximate profile location for discovery and at the start of each refined live search. Free surprise calls are worldwide and do not require device location. If you say that you are open to surprise calls, we store when that period ends and when your app was last open, and delete this when the period ends or you stop. Travel Mode saves a separate destination and labels your profile as visiting while active. Live search does not send your coordinates to other members. Live video media is processed by LiveKit for the call and is not stored by Delta unless you upload a clip as report evidence.</p>
      <p>We use MongoDB, Redis, ImageKit, LiveKit, Firebase (notifications), SMTP, and mobile stores as processors. We do not sell personal data. You can request deletion through in-app account delete or by emailing support.</p>
    </div>
  );
}
