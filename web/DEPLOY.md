# Self-host Jobfill

Run the web app, Gmail worker and PostgreSQL on one VPS or Raspberry Pi. Cloudflare Tunnel gives
the web app a public HTTPS address without forwarding router ports. Sign-in is limited to your
Google account. PostgreSQL and the worker have no published ports. The worker connects outbound
to Pub/Sub and Gmail.

## 1. Prepare the host

- **VPS:** Use an amd64 Linux VM. On Debian, follow the Docker Engine installation steps and
  install the Compose and Buildx plugins from the same apt repository. [Docker for Debian](https://docs.docker.com/engine/install/debian/)
- **Raspberry Pi 4 or 5:** Install 64-bit Raspberry Pi OS and verify `uname -m` prints
  `aarch64`. Follow Docker’s Debian apt instructions using arm64 packages. [Docker for Raspberry Pi OS](https://docs.docker.com/engine/install/raspberry-pi-os/)

Start Docker and check that all three commands run:

```sh
sudo systemctl enable --now docker
docker version
docker compose version
docker buildx version
```

Prefix Docker commands with `sudo` if your host requires it. Use the same Docker access for the
backup cron job below. Install Git if needed, then clone and use a revision containing the
production Compose file:

```sh
git clone https://github.com/slimabbadi/jobfill.git
cd jobfill
install -m 600 web/.env.example .env
```

## 2. Add the public address and Google credentials

1. Add your domain to Cloudflare. Create a remotely managed tunnel and add a published
   application hostname such as `jobs.example.com`. Set its service URL to `http://web:3400`,
   using the Compose service name. Copy the connector token into `TUNNEL_TOKEN` in the root
   `.env`. Leave `COMPOSE_PROFILES=tunnel` to start the connector with Jobfill.
   [Cloudflare Tunnel setup](https://developers.cloudflare.com/tunnel/get-started/)
2. Set `BETTER_AUTH_URL=https://jobs.example.com` and `OWNER_EMAIL` to the Google account you
   will use. Generate separate values for `POSTGRES_PASSWORD` with `openssl rand -hex 32` and
   `BETTER_AUTH_SECRET` with `openssl rand -base64 32`. The app uses secure session and
   Gmail-connect cookies in production. Keep the same auth secret across updates and restores.
3. In Google Cloud Console, use a **Web application** OAuth client and add both exact authorized
   redirect URIs for your hostname:
   - `https://jobs.example.com/api/auth/callback/google` for sign-in.
   - `https://jobs.example.com/api/gmail/callback` for connecting Gmail.
4. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Enable the Gmail and Pub/Sub APIs and
   follow the [Gmail setup](README.md#google-cloud-setup) to create the topic, pull subscription
   and subscriber service account. Set `GMAIL_TOPIC` and `PUBSUB_SUBSCRIPTION` to the full names
   under your Google Cloud project. Gmail access is read-only.
5. Put the Pub/Sub subscriber key outside the repo and make it readable by the worker’s container
   group, GID 1000 on a standard Docker install. For example, from a private copy named
   `pubsub-key.json` in your home directory:

   ```sh
   sudo install -d -m 0700 /etc/jobfill
   sudo install -o root -g 1000 -m 0640 ~/pubsub-key.json /etc/jobfill/pubsub-key.json
   ```

   Set `PUBSUB_KEY_FILE=/etc/jobfill/pubsub-key.json`. Compose mounts that file read-only.
   If your Docker setup remaps container IDs, use the mapped worker group instead. Remove the
   temporary key copy from your home directory once the worker is up.

## 3. Start and connect

Run these commands from the repo root:

```sh
docker compose -f docker-compose.prod.yml up -d
docker compose -f docker-compose.prod.yml ps -a
docker compose -f docker-compose.prod.yml logs --tail=80 migrate web worker cloudflared
```

The migration service runs `node dist/migrate.mjs`, a bundled copy of drizzle-orm's migrator, so the images
carry no build tooling. It should exit with code 0. The database, web app and worker should become
healthy. A healthy worker can query PostgreSQL. Settings → Gmail shows whether Gmail is connected
and whether the Gmail watch is active. The tunnel health check indicates whether it has connected
to Cloudflare.

Open your public HTTPS address, sign in, and click **Connect Gmail** in Settings. In the web
app’s **Browser extension** section, create a device token and copy it while it is visible.
In the extension, open **Backup and settings** → **Sync with your Jobfill server**. Paste the
same HTTPS address and the token, click **Test connection**, then **Turn on sync**. Repeat with
a separate token on each browser. Revoke a device’s token from the web app when you stop using it.

Enabling sync merges your existing extension jobs with the server. Newer edits win by
`updatedAt`, and the server keeps its version on ties. The extension stays usable offline and
sends queued changes when it reconnects. Your profile, files and saved answers stay local.

### Other HTTPS options

For either option, clear `COMPOSE_PROFILES` in `.env`. Add a local Compose override named
`compose.loopback.yml` to give the host proxy access to the web app:

```yaml
services:
  web:
    ports:
      - "127.0.0.1:3400:3400"
```

Include `-f compose.loopback.yml` after the production Compose file in commands that start or
update Jobfill.

- **VPS with a public IP:** Point your domain at that IP and open ports 80 and 443 for Caddy.
  Configure Caddy with your domain and `reverse_proxy 127.0.0.1:3400`. Use the resulting HTTPS
  URL for the auth base URL, Google redirect URIs and extension. [Caddy reverse proxy](https://caddyserver.com/docs/quick-starts/reverse-proxy)
- **Private access:** Install Tailscale on the host and your devices. Use
  `tailscale serve --bg 3400` and use the resulting HTTPS hostname for auth, redirects and
  extension sync. Access requires a device on your tailnet. [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve)

## Release and update

Develop and test on your own computer. To release, tag a commit that passed CI and push the tag:

```sh
git tag v1.2.0
git push origin v1.2.0
```

The Release workflow runs the tests again and builds the web and worker images for amd64 and
arm64 on native runners. It pushes them to `ghcr.io/<owner>/jobfill-web` and `jobfill-worker`,
then creates the GitHub release. GitHub makes new packages private, so after the first release
open both packages on GitHub, go to **Package settings**, and set their visibility to public.
The images hold no secrets; the server gets those from `.env` at runtime.

The server follows releases with `deploy/pi-update.sh`. Once it's on a release, it never builds,
so updates take seconds even on a Raspberry Pi. Run it from cron every 10 minutes:

```sh
*/10 * * * * /srv/jobfill/deploy/pi-update.sh >> /srv/jobfill-update.log 2>&1
```

Set `JOBFILL_APP_DIR` and `JOBFILL_BACKUP_DIR` in the cron line if you don't use the default
`/opt/jobfill` layout. When a new release appears, the script:

1. Dumps PostgreSQL to `before-<tag>.dump`.
2. Checks out the tag, sets `JOBFILL_TAG` in `.env`, then pulls the images.
3. Restarts the stack and waits for it to be healthy.
4. Only once it is healthy, deletes older `before-*.dump` files in the backup folder. It keeps
   the newest 5 (by modification time) and always this update's own; set
   `JOBFILL_KEEP_BEFORE_DUMPS` (a positive integer) to change that. A failed update prunes
   nothing. Pruning only removes regular files named `before-*.dump` directly in that folder,
   never the nightly `jobfill-*.dump` files, R2 copies or the database.

If the stack doesn't become healthy, it switches back to the previous version and exits with an
error. Run `deploy/pi-update.sh v1.1.0` to move to a specific release, including going back to
an older one.

Check the result and logs:

```sh
docker compose -f docker-compose.prod.yml ps -a
docker compose -f docker-compose.prod.yml logs --tail=80 migrate web worker cloudflared
```

Without `JOBFILL_TAG`, `docker compose -f docker-compose.prod.yml up -d --build` still builds
from the checkout, for testing an unreleased commit on the server. Compose applies migrations
before starting the updated app and worker. Use
`docker compose -f docker-compose.prod.yml logs -f web worker` to follow logs. For the tunnel,
check that its route still targets `http://web:3400` and that the connector is healthy.

## Back up and restore

`deploy/backup.sh` runs nightly and protects against losing the host, including a Raspberry Pi
SD card failure. It dumps PostgreSQL, encrypts the dump on the Pi with [age](https://age-encryption.org)
using a public key, and uploads it to a Cloudflare R2 bucket with rclone. R2 only ever sees
ciphertext, and the private key never lives on the Pi. It keeps the newest 30 daily copies in R2,
plus the last copy of each of the past 12 months. It exits non-zero and prints `BACKUP FAILED` to
stderr if any step fails, including the upload. It also keeps 14 days of plain dumps in
`/opt/jobfill/backups` (mode 600) for fast restores while the Pi is healthy.

The dump holds only the database. To rebuild after losing the Pi you also need `.env` (including
`BETTER_AUTH_SECRET` and `POSTGRES_PASSWORD`), the Pub/Sub key file and the tunnel token. Keep
those in a password manager too.

### One-time setup

1. **Create the bucket.** In the Cloudflare dashboard open **R2 Object Storage** and create a
   bucket named `jobfill-backups`. The free tier of 10 GB is far more than 42 dumps need.
2. **Create a bucket-scoped token.** In R2 choose **Manage API tokens** → **Create API token**.
   Set the permission to **Object Read & Write** and limit it to the `jobfill-backups` bucket.
   Pruning needs delete rights, which this permission includes. Copy the **Access Key ID**, the
   **Secret Access Key** (shown once) and the endpoint `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`.
3. **Install the tools on the Pi.**

   ```sh
   sudo apt install age rclone
   rclone config providers | grep -i cloudflare   # if empty, install a newer rclone from rclone.org
   ```

4. **Write the rclone config** as the user that runs the cron job, readable only by that user:

   ```sh
   install -m 600 /dev/null /opt/jobfill/rclone.conf
   nano /opt/jobfill/rclone.conf
   ```

   ```ini
   [jobfill-r2]
   type = s3
   provider = Cloudflare
   access_key_id = <Access Key ID>
   secret_access_key = <Secret Access Key>
   endpoint = https://<ACCOUNT_ID>.r2.cloudflarestorage.com
   region = auto
   no_check_bucket = true
   no_head = true
   ```

   `no_check_bucket` stops rclone from trying to create the bucket, which a bucket-scoped token
   isn't allowed to do. `no_head` skips the check rclone runs after each upload: Debian's rclone
   1.60 asks for the object by version id, which R2 answers with `501 Not Implemented`. The
   backup script compares the uploaded size itself. R2 has no ACLs, so leave `acl` out. Check it works with
   `RCLONE_CONFIG=/opt/jobfill/rclone.conf rclone lsf jobfill-r2:jobfill-backups`. An empty bucket
   prints nothing and no error; a permission error points at the token.
5. **Generate the age key pair on your own computer, not on the Pi.** age 1.4 and newer make a
   post-quantum key by default, which Debian's age 1.2 can't encrypt to, so add `-pq=false` there:

   ```sh
   age-keygen -pq=false -o jobfill-backup.key    # age 1.4 or newer
   age-keygen -o jobfill-backup.key              # age 1.3 or older (no -pq flag)
   age-keygen -y jobfill-backup.key              # prints the public key, starting with age1
   ```

   Save the contents of `jobfill-backup.key` in your password manager and in one second place
   such as an offline backup, then remove the file from your computer if you like. **Without this
   key the backups can't be decrypted**, so don't skip the second copy and do the restore test
   below before relying on it. Never put it on the Pi or in the repo.
6. **Put the public key on the Pi.** It is not secret.

   ```sh
   echo 'age1...paste the public key...' > /opt/jobfill/backup-age-recipients.txt
   ```

7. **Run it once by hand** and check the output ends with `backup finished`:

   ```sh
   /opt/jobfill/app/deploy/backup.sh
   RCLONE_CONFIG=/opt/jobfill/rclone.conf rclone lsf jobfill-r2:jobfill-backups
   ```

   age 1.4 and newer print a notice about quantum computers on every classic-key run. It is
   harmless; the backup succeeded if the script exits 0.
8. **Add the cron job** with `crontab -e` as a user that can run Docker:

   ```sh
   0 2 * * * /opt/jobfill/app/deploy/backup.sh >> /opt/jobfill/backup.log 2>&1
   ```

   Nothing alerts you if cron itself stops running. For that, make a free check at
   healthchecks.io (or similar) and add its ping URL to the cron line as
   `JOBFILL_BACKUP_PING_URL=https://hc-ping.com/<id>` before the command. The script pings it only
   after a fully successful run, so a missed or failed night raises the alert. Keep that URL out of
   the repo.

The script's defaults match `deploy/pi-update.sh` (`/opt/jobfill/app`, `/opt/jobfill/backups`).
Override them with `JOBFILL_APP_DIR`, `JOBFILL_BACKUP_DIR`, `JOBFILL_AGE_RECIPIENTS`,
`JOBFILL_BACKUP_REMOTE`, `RCLONE_CONFIG`, `JOBFILL_KEEP_DAILY`, `JOBFILL_KEEP_MONTHLY` and
`JOBFILL_KEEP_LOCAL_DAYS`. The token lives on the Pi and can delete backups, so someone who gets
into the Pi could erase the bucket as well. Your copy of the key and the monthly restore test are
what you fall back on.

### Restore

Use the same `BETTER_AUTH_SECRET` and pause extension sync on each browser before replacing the
data. Take a dump of the current database first if it is reachable. On a new Pi, set up the host
and `.env` from sections 1 to 3 first, then recreate `/opt/jobfill/rclone.conf` from the token
(or create a new token). Work in RAM-backed `/dev/shm` so the key and plain dump never touch the
SD card:

```sh
cd /opt/jobfill/app
export RCLONE_CONFIG=/opt/jobfill/rclone.conf
rclone lsf jobfill-r2:jobfill-backups | tail -n 5     # pick a backup
work=$(mktemp -d /dev/shm/jobfill-restore.XXXXXX)
cat > "$work/key"                                      # paste jobfill-backup.key, then Ctrl-D
rclone copyto jobfill-r2:jobfill-backups/jobfill-YYYY-MM-DD.dump.age "$work/restore.dump.age"
age -d -i "$work/key" -o "$work/restore.dump" "$work/restore.dump.age"
docker compose -f docker-compose.prod.yml exec -T db pg_restore -l < "$work/restore.dump" | head -n 5
```

`age` checks the whole file before it writes it, so a truncated or tampered download fails here
instead of half-restoring. Then start the database, stop its writers and load the dump:

```sh
docker compose -f docker-compose.prod.yml up -d --wait db
docker compose -f docker-compose.prod.yml stop web worker
docker compose -f docker-compose.prod.yml exec -T db \
  pg_restore -U jobfill -d jobfill --clean --if-exists --single-transaction --exit-on-error \
  < "$work/restore.dump" &&
  docker compose -f docker-compose.prod.yml run --rm migrate &&
  docker compose -f docker-compose.prod.yml exec -T db \
    psql -U jobfill -d jobfill -v ON_ERROR_STOP=1 -c "UPDATE app_settings SET sync_epoch = gen_random_uuid() WHERE id = 'app';" &&
  docker compose -f docker-compose.prod.yml up -d
rm -rf "$work"
```

If the Pi is fine and you only need a recent copy, skip R2 and the key: use a plain dump from
`/opt/jobfill/backups` (`jobfill-YYYY-MM-DD.dump`, or the `before-<tag>.dump` that
`deploy/pi-update.sh` writes) in place of `"$work/restore.dump"`.

The migration adds sync metadata to older dumps. The SQL then rotates the sync epoch, which
a dump otherwise restores to its saved value. Resume sync in the same browser profiles.
Extensions that previously recorded the server's epoch will send their local jobs again and
read the restored job list from the beginning. Before a future restore, let each browser
complete a sync with the updated extension and server so it records the epoch.
Tokens created after the dump must be created again. If the auth secret changed, reconnect Gmail.

### Monthly restore test

Put a monthly reminder in your calendar. A backup you haven't restored is only a hope. Run the
download and decrypt steps above with the newest backup, then load it into a scratch database
instead of production and compare:

```sh
docker compose -f docker-compose.prod.yml exec -T db createdb -U jobfill restore_test
docker compose -f docker-compose.prod.yml exec -T db \
  pg_restore -U jobfill -d restore_test --no-owner --exit-on-error < "$work/restore.dump"
docker compose -f docker-compose.prod.yml exec -T db psql -U jobfill -d restore_test -Atc 'select count(*) from jobs'
docker compose -f docker-compose.prod.yml exec -T db psql -U jobfill -d jobfill -Atc 'select count(*) from jobs'
docker compose -f docker-compose.prod.yml exec -T db dropdb -U jobfill restore_test
rm -rf "$work"
```

The two counts should match, or differ only by jobs added since 02:00. Also check that the
newest file in `rclone lsf` is from last night.
