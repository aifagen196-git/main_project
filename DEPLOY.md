# Deploying AIFAGen

Production runs on one server with Docker Compose: **Caddy** (HTTPS and routing) in
front of an **nginx** container serving the website and a **Node** container running
the API. The database, login and file storage are in Supabase, so the server holds no
user data.

```
browser -> Caddy (443) -+-> frontend (nginx :80)        aifagenlabs.com, www
                        +-> backend  (node :3000)       /api/*  (prefix removed by Caddy;
                                                         the API puts it back, see app.js)
                        api.aifagenlabs.com -> backend  (prefix kept)
```

## Settings

One file, `.env` in the project folder next to `docker-compose.yml`, feeds the API
container (`env_file: .env`). Never commit it. Full list with explanations:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#settings). The ones a deploy needs:

| Setting | Value |
|---|---|
| `SUPABASE_URL` | the project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | the secret key (`sb_secret_...`) from Supabase, Settings, API Keys |
| `CORS_ORIGIN` | `https://aifagenlabs.com,https://www.aifagenlabs.com` (the portals don't need to be here) |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | live keys from Razorpay |
| `RAZORPAY_WEBHOOK_SECRET` | a long random value you choose; also entered in Razorpay (below) |
| `RAZORPAY_CURRENCY` | `USD` |
| `ANTHROPIC_API_KEY` (and/or `GROQ_API_KEY`, `GEMINI_API_KEY`) | at least one AI provider |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile, the "are you human" check on sign-in and sign-up (see below); empty = check off |
| `GITHUB_TOKEN` | optional: lets the admin "Start refresh" button run the collectors |

`NODE_ENV=production` and `PORT=3000` are set by `docker-compose.yml`. The WhatsApp
community link is in the website code, not a setting.

## First-time setup

1. Create the Supabase project and run every file in `supabase/migrations/` in order in
   the SQL Editor. In Supabase turn **off** "Allow anonymous sign-ins", and under
   Authentication, Rate Limits turn **on** "IP address forwarding" (otherwise Supabase
   counts all users' sign-ins as one visitor, this server).
2. Point DNS for `aifagenlabs.com`, `www` and `api` at the server; open ports 80 and 443.
3. Create `.env` as above, then:
   ```bash
   git clone https://github.com/aifagen196-git/main_project.git && cd main_project
   docker compose up -d --build
   ```
   Caddy gets the HTTPS certificates by itself on first start.
4. **Razorpay webhook** (Dashboard, Live mode, Account & Settings, Webhooks, Add):
   URL `https://aifagenlabs.com/api/payments/webhook`, secret = `RAZORPAY_WEBHOOK_SECRET`,
   events `payment.captured` and `order.paid`. This is what switches on a plan when a
   customer closes the page right after paying.
5. **Cloudflare Turnstile** (free; Cloudflare dashboard, Turnstile, Add widget): mode
   Managed, hostnames `aifagenlabs.com`, `www.aifagenlabs.com`, `admin.aifagenlabs.com`
   and `team.aifagenlabs.com`: both portals show the same check when signing in. Put the site key and secret key in
   `.env` as `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY`, then `docker compose up -d`.
   The website and admin console fetch the site key from the API, so no rebuild is
   needed.
6. Make the first admin: create the account normally, then in the SQL Editor run
   `insert into public.admins (user_id) select id from auth.users where email = 'you@example.com';`
   On first admin sign-in they scan a QR code with an authenticator app.
7. Collectors: see below.

## Releasing a new version

```bash
git pull origin main
docker compose up -d --build
```

Then check `https://aifagenlabs.com/api/health` says "AIFAGen Backend Running" and that
the latest commit is what you expect: `git log --oneline -1`.

- **Database changes first.** If the release adds files in `supabase/migrations/`, run
  them in the SQL Editor **before** the deploy, in number order.
- **New settings** go into `.env` before the rebuild; changing `.env` alone needs
  `docker compose up -d` to take effect.
- **Rolling back:** `git checkout <previous commit>` then `docker compose up -d --build`.
  Migrations are not undone; they are written to be safe to re-run.
- **Look at the CI result** on GitHub for the commit first (green tick = tests passed).

## Staff tools release (admin roles, employees, messages, support chat, meetings)

One release that adds: super admins and sub-admins with chosen sections, employees and
attendance, staff messages, the website's Help chat (customers talk to admins), and
meetings. In this order:

1. **Database:** nothing to run. Every migration up to `0047` is already on the live
   database, except `0034`, which is held back on purpose. **Don't run `0034`** with this
   release: the website that is live until then needs the links it removes, and it is
   only useful if the jobs table moves to its own database.
2. **API:** release as usual (above). New settings:
   - `CHAT_ENCRYPTION_KEY` (**required**, see "Chat encryption" below)
   - optional: `TEAM_PORTAL_URL`, `API_PUBLIC_URL`, and the two Google settings in the
     section below.
3. **Admin console:** rebuild (without `VITE_API_URL`) and serve it as described under
   "Employee portal" (its own Caddy block with `/api`). It now has Support, Messages,
   Meetings, Employees and Attendance. The existing admin is a super admin. Other
   admins are added in System, where a super admin picks their role and sections. A new
   email gets a link to create a password, or a first password set there.
4. **Employee portal:** the steps in the next section.
5. **Check:** the website shows a "Help" button at the bottom right after signing in;
   a message sent there appears in the admin console under Support.

### Chat encryption

Staff messages and support chats are encrypted before they are stored: message text,
file names and the files themselves. The database and file storage only hold scrambled
data; only the API, with `CHAT_ENCRYPTION_KEY`, can read them.

- **Use the same key as the development copy.** The chats already in the live database
  were encrypted on 2026-11-26 with the key in the developer's `backend/.env`. Copy that
  exact `CHAT_ENCRYPTION_KEY` line into the server's `.env`. A different key makes those
  chats show "This message can't be shown".
- **Keep a copy of the key somewhere safe, away from the server** (a password manager).
  If it's lost, stored chats can't be recovered by anyone.
- Never put the key in git, chat or email.
- On start the API logs `Chat encryption: on`. If it says OFF, the key is missing and new
  messages are stored as plain text.
- Changing the key later: put the new key in `CHAT_ENCRYPTION_KEY` and the old one in
  `CHAT_ENCRYPTION_KEYS_OLD`, restart, then run
  `node scripts/encryptChatHistory.mjs --apply --rotate` in `backend/`.
- File downloads now come from the API (`/api/chat-files`), not from Supabase storage
  links.

**Staying signed in.** Staff and customers stay signed in on a device until they sign out,
change their password or an admin signs them out. A busy server or a lost connection
doesn't sign anyone out; the apps keep the session and try again.

**Two-step sign-in** for staff is set with `STAFF_TWO_STEP` in the server `.env`: `all`
(the default), `admins` (admins only) or `off`. The portals follow it without a rebuild.
With it off, a stolen staff password is enough to get in.

Other protections in this release:
- **Linked devices.** Staff can see every device they're signed in on and sign any of
  them out. In the admin console it's under Operations → Linked devices; in the employee
  portal it's on the Profile page. Admins can also sign an employee out on every device
  (Employees → Account → Sign out everywhere). Deactivating an employee also signs them
  out everywhere.
- **Security policy (CSP)** in both portal builds. It allows connections only to the API
  on the portal's own address (`/api`, forwarded by Caddy). Build without `VITE_API_URL`;
  setting it adds that API host to the allowed list instead.
- **No caching.** Chat, support, admin and sign-in responses are marked `no-store`, so
  they aren't kept in browser or proxy caches.

Who can do what: a super admin can do everything. A sub-admin only opens the sections
ticked for them, plus Employees, Messages and Meetings, which every admin has. Only a
super admin can add, change or remove admins, or change another admin's password, email
or two-step sign-in (System → Admins). Making an existing customer account an employee
needs the Users section.

### Recruiter assignments

Team → Recruiter assignments shows every consultant (customer) and which employee looks
after them. Each consultant has one recruiter; change it in the row, or tick several and
assign them together. Deactivated employees who still have consultants are flagged. Super
admins can always use it; sub-admins need the "Recruiter assignments" section. Every
change is in the audit log.

Each recruiter sees their own consultants in the employee portal, under Consultants:
contact details, field, plan, work authorization and applications. It is read only, and
a consultant disappears from the list as soon as they are moved to someone else.

### Announcements

- Admins post them under Announcements, to Staff, Customers or Everyone. They can be
  pinned, and can have a "show until" date.
- Staff see a feed with an unread badge in both portals. Customers see a banner on the
  website after they sign in.
- Posting needs the "Post announcements" section for sub-admins. Super admins can always
  post.

## Employee portal (team.aifagenlabs.com)

A separate small website for employees: messages, their consultants, attendance and profile.
Like the admin console, its source is handed over separately (it is not in this repo).
It only talks to the API, so it holds no keys.

1. DNS: an `A` record for `team` pointing at the server.
2. `.env`: set `TEAM_PORTAL_URL=https://team.aifagenlabs.com` (where invitation and
   password emails send employees; admins' emails use `https://admin.aifagenlabs.com`
   unless `ADMIN_PORTAL_URL` is set). Then `docker compose up -d`.
3. Supabase, Authentication, URL Configuration, Redirect URLs: add
   `https://team.aifagenlabs.com/**`. Only needed if Resend isn't set up (see below):
   without it, Supabase's own links land on the main website instead.
4. Build it: in the portal folder run `npm ci`, then `npm run build`. **Don't set
   `VITE_API_URL`**: a build without it calls the API at `/api` on its own address,
   which Caddy forwards (step 5), exactly like the main website. That avoids the
   `api.aifagenlabs.com` block, whose CORS handling breaks calls from other sites (see
   "Known leftovers"). Copy the `dist/` folder to the server, for example to
   `./team/dist`. (The release package already has both `dist/` folders, a
   `docker-compose.override.yml` with the two mounts and the Caddy blocks, so steps 4
   and 5 are copy and paste.) To check a build locally first: `npm run preview` serves it the same
   way, with `/api` forwarded to the API on port 5000.
5. Caddy: serve those files on the new address, forward `/api` to the backend, and
   send every other unknown path to `index.html`. Mount `./team/dist` into the Caddy
   container at `/srv/team` (read-only), then add:

   ```
   team.aifagenlabs.com {
       encode gzip
       handle_path /api/* {
           reverse_proxy backend:3000 {
               header_up X-Real-IP {http.request.remote.host}
               header_up X-Forwarded-For {http.request.remote.host}
               header_up X-Forwarded-Proto {http.request.proto}
           }
       }
       handle {
           root * /srv/team
           try_files {path} /index.html
           file_server
       }
       header {
           Strict-Transport-Security "max-age=31536000; includeSubDomains"
           X-Frame-Options DENY
           X-Content-Type-Options nosniff
           Referrer-Policy no-referrer
           Permissions-Policy "camera=(), microphone=(), geolocation=()"
       }
   }
   ```

   The admin console is set up the same way on `admin.aifagenlabs.com`: DNS record,
   `npm run build` in `admin/` without `VITE_API_URL`, `dist/` mounted at
   `/srv/admin`, and the same block with `admin.aifagenlabs.com` and `/srv/admin`.
   Neither portal needs to be in `CORS_ORIGIN` when served this way.

Employees are added in the admin console (Team, Employees), in one of two ways:
- **Email an invitation:** they choose their own password from the link.
- **Set a first password:** no email is sent; the admin passes the password on. Use this
  until email is set up (below). "Set new password" in the same list helps
  someone who is locked out.

Either way they set up an authenticator app on first sign-in.

**Staff emails go through Resend.** New admins and employees, and "Forgot password" on
the two portals, get a link to create their own password. Set this up before launch:
1. At resend.com, Domains, add `aifagenlabs.com` and add the DNS records it shows. Wait
   for "Verified". (They sit beside the Google mail records; don't change those.)
2. API Keys: create a key with "Sending access".
3. Server `.env`: `RESEND_API_KEY=` the key, and
   `EMAIL_FROM=AIFAGen <no-reply@aifagenlabs.com>`. Restart the API.
4. Check: on the admin console press "First time here, or forgot your password?" and
   enter an admin's email. The link should arrive within a minute.

**Customer emails** (sign-up confirmation, password reset) are still sent by Supabase.
Its built-in sender only delivers to members of the Supabase organization and is limited
to a few emails an hour. In Supabase, Authentication, Emails, SMTP Settings, turn on
custom SMTP; the same Resend account works (host `smtp.resend.com`, port `465`, user
`resend`, password: the API key).

If someone loses their phone, an admin uses "Reset two-step" on the Employees page.

### Installing the portals as apps

The employee portal and the admin console can be installed like apps: on Android and
desktop Chrome/Edge an "Install" button appears; on iPhone/iPad, Share → Add to Home
Screen. They then open full screen from their own icon. For this to work:

- Serve them over **HTTPS** (Caddy does this automatically).
- Serve `sw.js` and `manifest.webmanifest` from the site root, as built (`dist/`).
  Don't give `sw.js` a long cache time; Caddy's default `file_server` is fine.
- The files in `dist/assets/` have content hashes in their names and can be cached
  for a long time.

The app keeps only its own screens on the device (HTML, scripts, icons), never account
data. A new release shows up the next time the app is opened.

## Google Meet for staff meetings (optional)

Without this, staff schedule meetings by pasting a link (Meet, Zoom, Teams). With it,
the "Schedule a meeting" form can create a Google Meet link and Google emails calendar
invitations. Needs the Google Workspace account; recording needs Business Standard or higher.

1. In Google Workspace, create (or choose) a user that owns the meetings calendar, for
   example `meetings@aifagenlabs.com`.
2. Google Cloud console: create a project, enable the **Google Calendar API**, create a
   **service account**, and add a **JSON key** for it. Keep the key file secret.
3. Google Workspace Admin console: Security, Access and data control, API controls,
   **Domain-wide delegation**, Add new: the service account's client ID, scope
   `https://www.googleapis.com/auth/calendar.events`.
4. On the server only (never in git): put the key file next to `.env`, mount it into the
   API container read-only, and set in `.env`:
   `GOOGLE_SERVICE_ACCOUNT_FILE=/path/inside/container/google-key.json` and
   `GOOGLE_CALENDAR_USER=meetings@aifagenlabs.com`. Then `docker compose up -d`.

## Looking after it

```bash
docker compose ps                    # is everything up?
docker compose logs -f backend       # API log (method, path, status; no search terms)
docker compose logs --tail 100 caddy
```

- The nightly job cleanup runs inside Supabase (pg_cron: `cleanup-old-jobs` and
  `cleanup-inactive-jobs`). Since migration 0030 it measures job age from the last
  successful collector run, so it never empties the site if the collectors stop.
- Supabase backups: enable daily backups in the Supabase dashboard.
- Rotating a key: change it in `.env` (and GitHub Secrets for the collectors), then
  `docker compose up -d`. Disable old Supabase keys only after the server uses the new one.

## Collectors (job gathering)

They live in a separate repository, `aifagen196-git/collectors`, and run on GitHub
Actions every 6 hours (`job-engine.yml`). Secrets are set in that repo under Settings,
Secrets and variables, Actions: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
`ANTHROPIC_API_KEY` and the job-board keys named in the workflow file.

A full run takes about two hours, so a **private** repo uses up GitHub's free 2,000
monthly minutes in a few days and GitHub then refuses scheduled runs (jobs go stale).
Keep the collectors repo **public** (free, unlimited), pay for minutes, or run a
self-hosted runner. The admin Collectors page shows a red banner when no run has arrived
for 12 hours, and can start a run if `GITHUB_TOKEN` is set.

## Known leftovers

- `docker-compose.yml` still passes `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` as
  build arguments; the website no longer uses them. Harmless; remove when convenient.
- The production Caddyfile does not set a Content-Security-Policy; the website adds its
  own through the built `index.html` (see `frontend/vite.config.js`).
- The `api.aifagenlabs.com` block in the Caddyfile adds `Access-Control-Allow-Origin "*"`
  and its two companion headers, which override the API's own allowed-origins list,
  and it answers every CORS preflight (`OPTIONS`) itself with an empty 204. Browsers
  then refuse any signed-in call from another site, so the portals are served with
  `/api` on their own address instead (see "Employee portal"). If anything does need
  `api.aifagenlabs.com` from a browser, remove those three header lines **and** the
  `@options` / `handle @options` block, and list the calling site in `CORS_ORIGIN`.
