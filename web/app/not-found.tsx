import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="page">
      <h1>That page isn’t here</h1>
      <p>The job may have been deleted. <Link href="/board">See all jobs</Link></p>
    </main>
  );
}
