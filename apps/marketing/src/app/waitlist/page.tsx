import { WaitlistForm } from "./waitlist-form";

export default function WaitlistPage() {
  return (
    <div className="prose">
      <h1>Join the waitlist</h1>
      <p>Get an email when Delta opens in your region.</p>
      <WaitlistForm />
    </div>
  );
}
