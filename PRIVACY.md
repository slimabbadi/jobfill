# Privacy policy

Jobfill is a personal tool. The browser extension and the web app are run by the person who
installs them, for their own job search. Nobody else operates a server that receives your data.

## The browser extension

Your profile, resume and job list stay in your browser's storage. The extension sends nothing
anywhere. When you fill a form, it writes into that page, and the page's owner receives what you
submit, as with any form.

## The web app and Gmail

If you connect Gmail to your own copy of the web app:

- It asks Google only for read access (`gmail.readonly`). It never sends, changes or deletes mail.
- It reads new messages to find replies about jobs on your list: receipts, interview invitations,
  offers and rejections.
- Job-related emails are kept in your own database for 90 days, then deleted. For other mail it
  keeps only the message id, so it doesn't download the same message twice.
- The Google refresh token is stored encrypted. Disconnecting Gmail in Settings revokes it and
  deletes the kept emails. Emails you filed under a job stay with that job until you delete it.
- Nothing is sold, shared, used for advertising, or used to train AI models.

Jobfill's use and transfer of information received from Google APIs adheres to the
[Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy),
including the Limited Use requirements.

## Questions

Open an issue at [github.com/slimabbadi/jobfill](https://github.com/slimabbadi/jobfill/issues).
