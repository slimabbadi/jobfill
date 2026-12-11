'use client';

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <>
      <h1>Your jobs couldn’t be loaded</h1>
      <p>Nothing is lost. The database may be unreachable.</p>
      <p><button type="button" className="btn primary" onClick={reset}>Try again</button></p>
    </>
  );
}
