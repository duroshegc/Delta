import type { Metadata } from "next";
import { WaitlistForm } from "@/components/waitlist-form";
import { APP_STORE, PLAY_STORE } from "@/lib/site";

export const metadata: Metadata = { title: "Download | Delta", description: "Get Delta for iPhone and Android." };

export default function DownloadPage() {
  const live = APP_STORE || PLAY_STORE;
  return (
    <div className="wrap page split">
      <div>
        <h1>{live ? "Get Delta on your phone." : "Coming to iPhone and Android."}</h1>
        <p className="lede">
          {live
            ? "Free to download, for adults aged 18 and over."
            : "We are getting Delta ready for the App Store and Google Play. Join the waitlist and we will send you the link."}
        </p>
        {live ? (
          <p className="stores">
            {APP_STORE ? <a className="btn btn-rose" href={APP_STORE}>App Store</a> : null}
            {PLAY_STORE ? <a className="btn btn-rose" href={PLAY_STORE}>Google Play</a> : null}
          </p>
        ) : null}
      </div>
      {live ? null : <WaitlistForm />}
    </div>
  );
}
