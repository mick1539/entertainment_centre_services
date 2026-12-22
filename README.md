# Entertainment Centre Services (proof of concept)

Fault reporting, asset register and ticketing for venue machines (arcades, bowling, pool).

- **QR code on every machine** opens a phone-friendly fault form (symptoms, notes, photo/video).
- **Site QR code** (e.g. at reception): pick the machine from pictures, then the unit, or "not sure" and the engineer confirms it on site. This link always shows the public form, even in a browser where staff are signed in; machine QR codes still recognise them.
- **Power sensors** report on/off over MQTT. A machine that is off for too long (30 min in production) raises a ticket by itself.
- **Tickets** are approved automatically, assigned to an engineer, and emailed out through **n8n**.
- **Engineers** check in by scanning the machine's QR code (proves they are at the right unit), record findings and upload proof-of-fix.
- **Dashboard** shows machine status, open tickets and the service metrics: fault → ticket, ticket → engineer on site, ticket → fixed, downtime.

Multi-tenant from the start: every record belongs to a customer (venue operator), and each customer has its own branding. The demo customer is branded as **King Pins** (Leeds, White Rose Centre).

## Run it (Mac, Apple silicon or Intel)

You need Docker Desktop. Then:

```bash
git clone https://github.com/mick1539/entertainment_centre_services.git
cd entertainment_centre_services
cp .env.example .env          # change the passwords/secrets in it
./scripts/use-lan-ip.sh       # puts the Mac's wifi address in .env, so QR codes work on phones
docker compose up -d --build
```

**Phones must use the Mac's wifi address, not localhost.** `./scripts/use-lan-ip.sh` detects it (`ipconfig getifaddr en0`) and sets `PUBLIC_BASE_URL`; re-run it whenever the Mac joins a different network, then reprint the QR codes. The first time a phone connects, macOS may ask whether Docker may accept incoming connections: choose **Allow** (or allow Docker under System Settings → Network → Firewall).

First start takes a few minutes (image downloads, n8n set-up). Then:

| What | Where |
|---|---|
| App (dashboard, forms) | http://localhost (from a phone: `http://<Mac LAN IP>`) |
| Emails (Mailpit inbox) | http://localhost:8025 |
| n8n (workflows) | http://localhost:5678 (create an owner account on first visit) |

If the phone still can't connect: check it is on the same wifi (not mobile data or a guest network that isolates devices), and that `http://<Mac IP>` opens in the Mac's own browser.

### Sign in

There are no passwords in the PoC. Each person has a personal sign-in link:

```bash
docker compose exec app node src/cli.js links
```

That prints a link for each demo person and the fault-report link behind each machine's QR code. Demo people:

| Role | Name | Email |
|---|---|---|
| admin (core ops) | Core ops | ecs_ops@boxofficeit.com |
| manager | Leeds site manager | manager_leeds@boxofficeit.com |
| engineer | Field engineer | engineer@boxofficeit.com |

All email goes to **Mailpit**, which catches it locally; nothing is delivered to these real addresses until you change the SMTP settings (see below).

## Machine photos

The demo ships with simple icons for each machine type. To use real photos (freely licensed, from Wikimedia Commons, credited automatically):

```bash
./scripts/fetch-demo-photos.sh
```

It downloads one photo per type into `app/public/img/photos/`, writes `CREDITS.md` there (author, licence, link; only CC0, public domain, CC BY and CC BY-SA are accepted), rebuilds the app and switches the machine types to the photos. Commit the folder to keep them. To use your own pictures instead, drop `air-hockey.jpg`, `basketball.jpg`, `racing.jpg`, `claw.jpg`, `bowling.jpg`, `pool.jpg` into that folder and run the same `UPDATE machine_type SET picture_url = ...` the script runs.

## Demo over the internet (Cloudflare tunnel)

Use this when phones can't reach the Mac directly, for example when the Mac's firewall is managed by your company. A Cloudflare quick tunnel gives the demo a public `https://….trycloudflare.com` address. That address is **new every time the tunnel starts**, so the QR codes must be reprinted each time. The script does the rest.

One-off setup: `brew install cloudflared`

| Do this | Command |
|---|---|
| Start the tunnel (or after a restart, sleep or new wifi) | `./scripts/demo-tunnel.sh start` |
| Check it's up and which address it uses | `./scripts/demo-tunnel.sh status` |
| Stop it after the demo | `./scripts/demo-tunnel.sh stop` |
| Get a fresh address | `./scripts/demo-tunnel.sh stop && ./scripts/demo-tunnel.sh start` |

`start` makes sure the stack is running, starts `cloudflared`, reads the new address, writes it to `PUBLIC_BASE_URL` in `.env`, restarts the app so QR codes and email links use it, and prints:
- the demo address,
- a ready-signed-in link to the **QR codes** page: open it and print. Codes printed for an earlier address no longer work,
- everyone's sign-in links.

Notes:
- While the tunnel runs, anyone with the address can open the demo. Stop it when you're done.
- If `status` says the address isn't answering, wait a minute. Quick tunnels sometimes take a little while to go live.
- For an address that never changes, set up a named Cloudflare tunnel on your own domain later. Then set `PUBLIC_BASE_URL` once and skip this script.
- On a network where phones can reach the Mac, `./scripts/use-lan-ip.sh` (wifi address, no tunnel) still works.

## Demo script (about 5 minutes)

1. **Print QR codes**: sign in as admin, open **QR codes** using the Mac's LAN address (the codes point at whatever address you opened the page on, or `PUBLIC_BASE_URL`).
2. **Report a fault from a phone**: scan a code (or open a machine's `/r/...` link), tick symptoms, add a photo, send. The ticket is auto-approved and assigned, and emails appear in Mailpit.
3. **Report without knowing the unit**: scan the **site code** (top of the QR codes page, e.g. at reception). Tap the machine type from the pictures, then either pick the unit or choose **Not sure which one** and say where it is. The ticket is raised with the unit "to be confirmed". When the engineer scans that machine's own QR code, they're asked "Is this the faulty …?" and checking in confirms the unit. Staff can also set the unit on the ticket page.
4. **Sensor auto-raise**: on the dashboard, press **Simulate power off** on a machine. After `OFF_THRESHOLD_SECONDS` (120 s in `.env.example`) a ticket appears by itself, marked *sensor*, and emails go out.
   Command-line alternative: `docker compose exec simulator node sim.js off SNS-0003` (and `on` to restore).
5. **Engineer visit**: open the engineer's sign-in link on a phone, then scan the faulty machine's QR code → **check in** → enter findings, add a proof photo, submit. The manager is emailed that it's fixed.
6. **Close**: as manager, open the ticket and **Close** it. The ticket timeline shows each step with elapsed times; the dashboard tiles update.

## How it fits together

```
 phone ──HTTP──► Caddy :80 ──► app (Node/Express) ──► Postgres
                                 │   ▲
                 notifications   │   │ MQTT  ecs/sensors/<sensorId>/power  {"state":"on|off","ts":...}
                                 ▼   │
                     n8n ──SMTP──► Mailpit      Mosquitto ◄── simulator (later: ChirpStack / LoRaWAN gateway)
```

| Service | Image | Purpose |
|---|---|---|
| caddy | caddy:2-alpine | Reverse proxy on port 80. On a cloud VM, put your domain in `caddy/Caddyfile` for automatic HTTPS. |
| app | built from `app/` | Web UI, ticket rules, MQTT ingest, "off too long" watchdog. |
| postgres | postgres:16-alpine | Data (volume `pgdata`). |
| mosquitto | eclipse-mosquitto:2 | MQTT broker for sensor readings (internal only). |
| simulator | built from `simulator/` | Pretends to be the power sensors; heartbeat every 60 s plus on change. |
| n8n | n8nio/n8n:3.6.8 | Notification workflow "ECS notifications" (webhook → one item per recipient → send email). Imported and published automatically on start. |
| mailpit | axllent/mailpit | Catches all outgoing email for the demo. |

All images are multi-arch (arm64 + amd64). Data lives in named volumes, so `docker compose down` keeps it; `docker compose down -v` wipes everything (the demo data is re-seeded on next start).

**Why rules live in the app and channels in n8n**: the "off too long", auto-approve and auto-assign rules are in the app so they're testable and versioned with the data model. The app decides *who* to tell and *what* to say and posts one event to n8n; n8n decides *how* (email now, WhatsApp later) so channels can change without code. If n8n is down the app sends the email itself, so the demo never silently drops a notification.

> The n8n workflow is re-imported on every start. To customise it, duplicate it in n8n under a new name and change the app's `N8N_WEBHOOK_URL` path, or edit `n8n/workflows/ecs-notifications.json`.

## Configuration (.env)

| Setting | Default | Meaning |
|---|---|---|
| `OFF_THRESHOLD_SECONDS` | 120 (demo) | Off time before a sensor ticket is raised. Use **1800** (30 min) for real use. |
| `RESPECT_OPENING_HOURS` | false (demo) | Only raise sensor tickets while the site is open. Set **true** for real use. |
| `AUTO_APPROVE` / `AUTO_ASSIGN` | true | Approve new tickets / assign to the first engineer automatically. |
| `SIMULATOR_CONTROLS` | true | Show "Simulate power off/on" buttons on the dashboard. |
| `PUBLIC_BASE_URL` | blank | Address used in QR codes and email links. |
| `SMTP_*`, `NOTIFY_FROM` | Mailpit | Outgoing email. Point at a real provider for live delivery, then `docker compose up -d app n8n`. |

## Branding (per customer)

Each customer row has a `theme` JSON that styles the QR form, dashboard and emails for that operator's staff and engineers:

```json
{ "brand_name": "King Pins", "product_name": "Machine Care", "tagline": "The Crown Jewels of Bowling",
  "logo_url": "https://…/logo.svg", "primary": "#FFCF24", "primary_ink": "#000000",
  "header_bg": "#FFFFFF", "header_ink": "#000000", "accent": "#FFCF24", "link": "#7A5C00",
  "font_family": "Montserrat", "font_css_url": "https://fonts.googleapis.com/css2?family=Montserrat:wght@400;700" }
```

All keys are optional; anything missing falls back to the neutral default look. Colours must be hex, URLs must be https. To re-brand, update the row, e.g.
`docker compose exec postgres psql -U ecs -d ecs -c "UPDATE customer SET theme = theme || '{\"primary\":\"#E4002B\"}' WHERE slug='demo'"`.
The logo is loaded from the operator's website, so the header shows the brand name as text when the Mac is offline. Emails use a text wordmark because many mail clients block SVG logos.

## Data model

`customer` (name, theme) → `site` (address, timezone, opening hours) → `machine` (type, unit number, QR code, optional sensor, current power state)
`machine_type` (name, category, picture) · `person` (manager / engineer / admin, personal link token)
`ticket` (source qr/sensor/manual, symptoms, notes, raised by, status submitted → approved → assigned → fixed → closed, plus timestamps `fault_detected_at`, `created_at`, `approved_at`, `assigned_at`, `first_arrival_at`, `fixed_at`, `closed_at`)
`approval` (person or rule, when) · `visit` (engineer, arrival, unit confirmed by QR or typed number, findings, fixed) · `ticket_media` (report photos, proof-of-fix) · `ticket_event` (audit trail) · `sensor_reading` (timestamped on/off per machine)

Schema: `app/db/migrations/001_init.sql`. Migrations run automatically at start. Seed data: `app/src/seed.js` (runs once, when the database is empty).

### Metrics

- **Fault → ticket**: `created_at − fault_detected_at` (for sensor tickets, the fault starts when power went off).
- **Ticket → engineer on site**: `first_arrival_at − created_at`.
- **Ticket → fixed**: `fixed_at − created_at`.
- **Fault downtime**: `fixed_at − fault_detected_at` summed over tickets.
- **Sensor off time**: total time machines reported OFF (from `sensor_reading`).

## Moving to a cloud VM later

1. Copy the repo and `.env` to the VM, install Docker, `docker compose up -d --build`.
2. In `caddy/Caddyfile` replace `:80` with your domain (Caddy gets the TLS certificate), set `PUBLIC_BASE_URL=https://your.domain`.
3. Set real SMTP settings and long random secrets. Move data with `pg_dump` / `pg_restore`.
4. For real sensors, expose Mosquitto with authentication (or add ChirpStack) and map its uplinks onto `ecs/sensors/<sensorId>/power`.

## Not in the PoC yet

ChirpStack/LoRaWAN, WhatsApp notifications, proper logins and user admin screens, per-site engineer rotas, SLA targets, and editing sites and machine types in the UI (machines can be added on **Machines** as admin).
