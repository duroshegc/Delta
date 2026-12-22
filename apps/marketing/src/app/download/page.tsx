const ios = process.env.NEXT_PUBLIC_APP_STORE_URL;
const play = process.env.NEXT_PUBLIC_PLAY_STORE_URL;

export default function DownloadPage() {
  return (
    <div className="prose">
      <h1>Download Delta</h1>
      <p>Delta runs on iOS and Android. Store links appear when the listings go live.</p>
      <div className="cta-row">
        <a className={`btn btn-primary ${ios ? "" : "disabled"}`} href={ios || "#"}>
          {ios ? "App Store" : "App Store coming soon"}
        </a>
        <a className={`btn btn-ghost ${play ? "" : "disabled"}`} href={play || "#"}>
          {play ? "Google Play" : "Google Play coming soon"}
        </a>
      </div>
    </div>
  );
}
