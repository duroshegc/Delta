"use client";

export default function BlogError() {
  return (
    <div className="wrap page">
      <h1>The blog is not loading</h1>
      <p className="lede">This is on our side. Please try again in a few minutes.</p>
      {/* A real load, so the server asks again */}
      <p className="actions"><button className="btn btn-rose" type="button" onClick={() => window.location.reload()}>Try again</button></p>
    </div>
  );
}
