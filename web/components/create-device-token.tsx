'use client';

import { useActionState } from 'react';
import { createDeviceTokenAction } from '@/lib/actions';

export function CreateDeviceToken() {
  const [result, create, pending] = useActionState(createDeviceTokenAction, null);
  const token = result && 'token' in result ? result.token : undefined;
  return (
    <form action={create}>
      <div className="setting-body">
        <label className="field">
          <span>Device name</span>
          <input type="text" name="name" placeholder="Work laptop" maxLength={80} required />
        </label>
        {token && (
          <label className="field">
            <span>Device token</span>
            <input type="text" readOnly value={token} onFocus={(event) => event.currentTarget.select()} />
            <small>Copy this token into the extension. You can only see it now.</small>
          </label>
        )}
        {result?.message && <p className="problem" role="alert">{result.message}</p>}
      </div>
      <div className="setting-foot">
        <button type="submit" className="btn" disabled={pending}>{pending ? 'Creating…' : 'Create device token'}</button>
      </div>
    </form>
  );
}
