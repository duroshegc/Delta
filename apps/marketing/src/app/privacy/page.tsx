export default function PrivacyPage() {
  return (
    <div className="prose">
      <h1>Privacy policy</h1>
      <p className="note">Product draft. Not a lawyer-signed contract.</p>
      <p>We collect account data (email, password hash), profile data (photos, bio, interests, approximate location), usage events, wallet ledger entries, and live-session metadata (who joined, duration, billing).</p>
      <p>Location is used for discovery distance. Live video media is processed by LiveKit for the call and is not stored by Delta unless you upload a clip as report evidence.</p>
      <p>We use MongoDB, Redis, ImageKit, LiveKit, SMTP, and mobile stores as processors. We do not sell personal data. You can request deletion through in-app account delete or by emailing support.</p>
    </div>
  );
}
