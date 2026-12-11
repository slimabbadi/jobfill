import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Mark } from '@shared-ui/icons';
import { signInAction, signOutAction } from '@/lib/actions';
import { viewer } from '@/lib/auth';

export const metadata: Metadata = { title: 'Sign in' };

export default async function SignIn() {
  const who = await viewer();
  if (who === 'owner') redirect('/');
  return (
    <main className="centered">
      <div className="sign-in">
        <span className="logo"><Mark /></span>
        <h1>Jobfill</h1>
        {who === 'stranger' ? (
          <>
            <p>This is a private job list, and the account you used isn’t the owner’s.</p>
            <form action={signOutAction}><button className="btn primary">Use another account</button></form>
          </>
        ) : (
          <>
            <p>Your job applications and the replies to them.</p>
            <form action={signInAction}><button className="btn primary">Sign in with Google</button></form>
          </>
        )}
      </div>
    </main>
  );
}
