# Jobfill

Fills job applications from details you save once, and keeps a board of every job you
applied to. It works locally without AI, an account, a server or a weekly limit. You can also
sync your job list to your own server.

## Install (Chrome, Edge, Brave)

1. `pnpm install`, then `pnpm build`
2. Open `chrome://extensions` and turn on **Developer mode** (top right)
3. Click **Load unpacked** and pick the `dist/chrome-mv3` folder
4. The dashboard opens on the Profile page. Fill in your details and add your resume.

After `pnpm build` again, click the reload icon on Jobfill's card in `chrome://extensions`.

Firefox: `pnpm build:firefox`, then load `dist/firefox-mv2/manifest.json` from
`about:debugging` → This Firefox → Load Temporary Add-on (it unloads when Firefox closes).

## Sync your jobs

Run your own Jobfill server using the [deployment guide](web/DEPLOY.md). In the web app’s Settings,
create a token under **Browser extension**. In the extension’s **Backup and settings**, enter the
server’s HTTPS address and device token, test the connection, and choose **Turn on sync**.

## On/off switch

Use the **Fill and track on all sites** switch in the toolbar popup to pause autofill, the
keyboard shortcut, automatic tracking, saved-answer learning, and the page's fill button and
panel across all tabs. The setting persists across browser restarts. Your dashboard and saved
data remain available, and scheduled backups continue. Turn it on again to resume without
reloading.

## Using it

- **Fill:** on an application form, click **Fill application** at the bottom right, press
  `Alt+Shift+F`, or click **Fill this form** in the toolbar popup. Filled fields get a green
  outline. Required fields it couldn't answer get an amber one. When a form has a single file
  field with a generic label, Jobfill asks **Attach** or **Skip** before putting your résumé
  there; a field labelled résumé or cover letter is filled directly. It never submits for you.
- **Panel:** **Open panel** in the toolbar popup lists the page's fields: needs your
  confirmation, missing from your profile, no saved answer, ready to fill, and already filled
  on the page. Edit values in place (profile values, saved answers, résumé and cover letter),
  use **Go to field** or **Show** to scroll to the field and focus it, or **Copy** a saved value
  exactly as fill would use it. **Fill empty fields** fills the rest, and **Dashboard** opens
  your job list (the web app's board when sync is on). Fields inside embedded frames aren't
  listed.
- **Last fill:** **Review last fill** in the message after a fill opens the panel at a summary
  of that fill: what changed, what it left alone and why, what it couldn't fill, and what waits
  for your confirmation, each with its source (profile, saved answer, résumé or cover letter).
  It shows labels and sources, never the values, and is dropped when the panel closes.
- **LinkedIn:** turn on **LinkedIn job highlighter** under Tools in the dashboard to mark
  LinkedIn jobs you've applied to or been rejected from, plus possible matches by title or
  company. With sync on, the badge can open the job in the web app.
- **German and English:** labels are matched in both languages (Vorname, PLZ, Ort,
  Gehaltsvorstellung, Kündigungsfrist, Deutschkenntnisse...), Ja/Nein answers, German
  date formats, and German ATSs (Personio, softgarden, JOIN, Recruitee, onlyfy, d.vinci,
  rexx, SuccessFactors and more), including ones running on a company's own domain.
- **Tracking:** filling a form puts the job on your board as *Filled, not sent*. Clicking
  the form's Submit button, or reaching a "thank you for applying" page, moves it to
  *Applied*. Drag cards between columns as things move along, or add a job by its link. In the
  list view, tick several jobs (shift-click for a range) to move or delete them together, with undo.
- **Saved answers:** when you submit, answers you typed to questions your profile
  doesn't cover ("How did you hear about us?") are saved and reused on the next form.
  Edit or delete them on the Saved answers page.
- **Already applied:** opening a posting you already applied to shows a notice.

## Backups

Uninstalling the extension deletes its data. Jobfill saves a backup file every week to
`Downloads/jobfill-backups/`, and **Backup and settings** has export, restore and CSV.

## Web app

There is also a private web app for your job list, with Gmail replies. See [web/README.md](web/README.md).

## Development

```
pnpm dev         # Chrome with live reload
pnpm test        # field matching and job detection tests
pnpm typecheck
pnpm check       # workspace typechecks, Pi backup fixtures and unit tests
pnpm check:full  # also rebuild the extension, run browser tests and check bundle size
```

The Pi fixtures use Bash and Linux tools including `flock`. Browser tests need Docker and
Playwright Chromium (`pnpm exec playwright install chromium`). Stop any dev server in
`web/` first. The tests start their own server and a disposable Postgres database.

The fill logic is in `src/lib/fill.ts` (finding fields, reading labels, setting values)
and `src/lib/fields.ts` (which label means which profile field). To support a new
wording, add to the rules in `fields.ts` and a case to `tests/fill.test.ts`.

## License

Jobfill is licensed under [AGPL-3.0-only](LICENSE). You can self-host it and modify it. If you run a modified version as a network service, you must offer its source code to the users of that service.
