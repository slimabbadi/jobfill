import Link from 'next/link';

/** The "not found" message. Its page supplies the landmark: the app shell already has a `main`. */
export function NotFoundCard() {
  return (
    <div className="sign-in">
      <h1>That page isn’t here</h1>
      <p>The job may have been deleted.</p>
      <Link href="/board" className="btn">See all jobs</Link>
    </div>
  );
}
