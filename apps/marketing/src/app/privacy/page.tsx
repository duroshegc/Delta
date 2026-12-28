export default function PrivacyPage() {
  return (
    <div className="prose">
      <h1>Privacy policy</h1>
      <p className="note">Product draft. Not a lawyer-signed contract.</p>
      <p>We collect account data (email, password hash), profile data (photos, bio, interests, approximate location), the days you use the app, wallet ledger entries, and live-session metadata (who joined, duration, billing).</p>
      <p>If you ask for the verified badge, our team compares your selfie with your profile photos. Other members never see the selfie, and we delete it after the check.</p>
      <p>If you allow notifications, we keep an identifier for your phone so that we can send them. It is removed when you sign out. Notifications do not contain the text of messages.</p>
      <p>Location is used for discovery distance. Live video media is processed by LiveKit for the call and is not stored by Delta unless you upload a clip as report evidence.</p>
      <p>We use MongoDB, Redis, ImageKit, LiveKit, Firebase (notifications), SMTP, and mobile stores as processors. We do not sell personal data. You can request deletion through in-app account delete or by emailing support.</p>
    </div>
  );
}
