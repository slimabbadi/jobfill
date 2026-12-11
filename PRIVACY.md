# Privacy policy

Jobfill is a personal tool. You run the extension and the web app for your own job search.
If you publish the web app through a service such as Cloudflare Tunnel, that service handles
HTTPS requests to your server.

## The browser extension

Your profile, resume, cover letter and saved answers stay in your browser. The job list stays
there by default. If you turn on sync, the extension sends job details, notes and status history
to the Jobfill server you set up. The extension keeps its device token in browser storage,
and the server stores only its hash. Extension backups omit the token.

When you fill a form, Jobfill writes into that page, and the page’s owner receives what you
submit, as with any form.

## The web app and Gmail

If you connect Gmail to your own copy of the web app:

- It asks Google only for read access (`gmail.readonly`). It never sends, changes or deletes mail.
- It reads new messages to find replies about jobs on your list: receipts, interview invitations,
  offers and rejections.
- Job-related emails are kept in your own database for 12 months, then deleted. For other mail it
  keeps only the message id, so it doesn't download the same message twice.
- It looks for applications in replies you received in the last 12 months, such as receipts and
  rejections, and suggests adding them to your board. Nothing is added until you confirm.
- The Google refresh token is stored encrypted. Disconnecting Gmail in Settings revokes it and
  deletes the kept emails. Emails you filed under a job stay with that job until you delete it.
- If you choose a model to sort replies in Settings, emails that name a company on your list are
  sent to that model's provider (for example TypeSafe or OpenCode) to be classified. Word
  matching, the default, sends nothing.
- Nothing is sold, used for advertising, or used by Jobfill to train AI models.

Jobfill's use and transfer of information received from Google APIs adheres to the
[Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy),
including the Limited Use requirements.

## Questions

Open an issue at [github.com/slimabbadi/jobfill](https://github.com/slimabbadi/jobfill/issues).
