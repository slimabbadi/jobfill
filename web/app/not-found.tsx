import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="centered">
      <div className="sign-in">
        <h1>That page isn’t here</h1>
        <p>The job may have been deleted.</p>
        <Link href="/board" className="btn">See all jobs</Link>
      </div>
    </main>
  );
}
