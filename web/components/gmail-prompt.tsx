/** Offers to connect Gmail where replies would otherwise be missing. Shown only while no mailbox is connected. */
export function GmailPrompt({ children }: { children: React.ReactNode }) {
  return (
    <p className="prompt">
      <span>{children}</span>
      <a className="btn" href="/api/gmail/connect">Connect Gmail</a>
    </p>
  );
}
