<div align="center">
  <img src="public/assets/logo.svg" width="72" alt="">
  <h1>Tally</h1>
  <p><strong>A self-hosted subscription tracker.</strong><br>Every recurring payment in one place: what it costs, when it renews, and what cancelling has saved you.</p>
</div>

![Overview, dark theme](docs/screenshots/overview-dark.png)

Tally is a new app written from scratch. It doesn't use code from other subscription trackers, and it's MIT licensed. If you're coming from Wallos, you can bring your data across in one step (see [Moving from Wallos](#moving-from-wallos)).

## Features

- **Subscriptions.** Daily, weekly, monthly or yearly billing, every N periods, plus one-time purchases. Billing on the 31st stays on the last day of shorter months.
- **Service picker.** Start typing and choose from 180 known services; the name, logo, category, color and website fill in. Anything else can still be typed by hand.
- **Automatic or manual renewal.** Automatic renewals are logged as payments when their date passes. Manual ones show as overdue until you **Mark as paid**.
- **Overview.** Monthly and yearly cost, what's left to pay this month, a budget gauge, the next 30 days, and anything that needs a look: overdue bills, price rises, trials ending, cancellations coming up.
- **Savings.** Cancel with a date and Tally counts the payments you didn't make: "You've saved $312 this year by cancelling 4 subscriptions."
- **Price history.** Changing a price records it and flags "Price went up" for 90 days.
- **Free and discounted trials.** Set the trial price and the full price; totals and the calendar use the right one before and after the trial ends. **Planned cancellations** too, both with reminders that turn on by themselves when you set the date.
- **Pausing.** A paused subscription has no payments or reminders and isn't in your totals. Set a date and it resumes by itself.
- **Cancellation links.** A subscription's details link to the provider's own cancellation page, for services where it's known or when you add one.
- **Calendar** month view, and a private iCalendar feed for Apple Calendar, Google Calendar or Outlook.
- **Insights.** Spending by month (logged and expected), by category, by person and by payment method; most expensive subscriptions.
- **Reminders** as browser notifications (desktop and phone, no third-party service to set up), or by email (SMTP), ntfy, Discord, Slack/Mattermost, Telegram, Gotify, Pushover or any JSON webhook. Choose the hour, one or more days ahead (like 7 and 1), and an alert when a month goes over budget.
- **Several currencies**, with rates fetched from Frankfurter (no key needed) or set by hand.
- **Households**: track who pays for what, and split a cost equally or by set amounts. **Several users**, each with their own data.
- **Two-factor sign-in** with any authenticator app (QR code setup, one-time recovery codes).
- **Demo mode** with a shared `demo` / `demo` account and sample data that resets itself.
- **Import and export**: Wallos database, Tally JSON backup, CSV.
- **Bank statements.** Choose a CSV from your bank and Tally finds the payments that repeat. Nothing is added until you pick it, and the file isn't kept.
- **API keys** for scripts, and a read-only one for widgets and dashboards like [Home Assistant](docs/home-assistant.md).
- **Light and dark themes**, keyboard friendly (`n` adds a subscription; turn it off in Settings), installable as an app on phones and desktops, with the main screens still readable [offline](#offline).

## Screenshots

| Overview (light) | Subscriptions | Insights |
| --- | --- | --- |
| ![](docs/screenshots/overview-light.png) | ![](docs/screenshots/subscriptions-light.png) | ![](docs/screenshots/insights-dark.png) |

| Calendar | Adding a subscription | Phone |
| --- | --- | --- |
| ![](docs/screenshots/calendar-light.png) | ![](docs/screenshots/form-light.png) | ![](docs/screenshots/phone-dark.png) |

## Running it

### Docker Compose

```yaml
services:
  tally:
    build: .
    restart: unless-stopped
    ports:
      - "8080:8080"
    environment:
      TZ: America/New_York
    volumes:
      - tally-data:/data

volumes:
  tally-data:
```

```bash
docker compose up -d
```

Open http://localhost:8080 and create the first account. It becomes the admin.

Data lives in the `tally-data` volume. To keep it in a folder on the host instead, create the folder first and hand it to the app's user (`mkdir -p data && sudo chown 1000:1000 data`), then mount `./data:/data`; a folder Docker creates for you is owned by root and Tally can't write to it.

### Demo

Run a public demo with `DEMO=1`. The sign-in page offers a **Try the demo** button, and anyone can sign in with **demo** / **demo**.

```bash
docker build -t tally .
docker run -d -p 8080:8080 -e DEMO=1 tally
```

The demo account is filled with realistic sample data: overdue and upcoming bills, a free trial, a price rise, cancelled subscriptions and a year of payment history. It's rebuilt every hour (`DEMO_RESET_MINUTES`), and anything that sends messages, uploads files, reaches other servers or changes how the account signs in is turned off. Sign-ups are closed. Don't keep real data on a demo server.

### Without Docker

Needs Node.js 22.13 or newer. There are no packages to install.

```bash
npm start
```

## Configuration

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `8080` | Port to listen on. |
| `HOST` | `0.0.0.0` | Address to listen on. |
| `DATA_DIR` | `./data` | Where the database (`tally.db`) and uploaded logos live. Back this folder up. |
| `TZ` | system | Time zone for "today", renewals and reminders. |
| `TRUST_PROXY` | off | Set to `1` behind a reverse proxy that terminates HTTPS, so cookies are marked secure and sign-in limits use the real client address. |
| `REMINDERS` | on | Set to `off` to stop the hourly reminder job. |
| `DEMO` | off | Set to `1` to run a public demo (see [Demo](#demo)). |
| `DEMO_RESET_MINUTES` | `60` | How often the demo data is rebuilt. |
| `PUSH_CONTACT` | project URL | A `mailto:` or `https://` address push services can use to reach the server's operator. |
| `RATES_URL` | `https://api.frankfurter.dev/v1` | Exchange-rate service (Frankfurter-compatible). |

## Browser notifications

Open **Settings → Reminders → Turn on notifications** in each browser or phone you want reminders on. Then turn on **Remind me** for the subscriptions you care about; it's turned on for you when you enter a trial end or a planned cancellation. Tally checks once an hour, on the hour.

Under **When to remind**, choose the hour reminders go out, how many days ahead (several are fine, like `7, 1`), whether new subscriptions start with reminders on, and whether to be told when a month goes over budget. Each subscription can have its own days.

- Notifications need a secure connection: serve Tally over **https** (or use it on localhost).
- On iPhone and iPad (iOS 16.4 or later), add Tally to the Home Screen first (Share → Add to Home Screen), then turn notifications on from the Home Screen app.
- No account with Google, Apple or Mozilla is needed. Tally creates its own signing keys on first start and sends reminders encrypted, so the browser's push service can't read them.

## Offline

When the server can't be reached, Tally shows the main screens as they last were, with "Offline, last updated …" at the top. Adding and editing are turned off until it's back, and fresh data is used as soon as the server answers.

The saved copy stays in your browser. It's deleted when you sign out and is never shown to anyone else who signs in there. Browsers only allow this over **https** (or on localhost); on plain http nothing is saved.

## Two-factor sign-in

Turn it on under **Settings → Account**: scan the QR code with an authenticator app (1Password, Google Authenticator, Authy, Microsoft Authenticator and so on), enter a code, and save the ten recovery codes. Each recovery code works once if you lose your phone.

If someone is locked out, an admin can reset their two-factor sign-in under **Settings → Users**. If the admin is the one locked out, run this where Tally is installed:

```bash
docker exec tally node server/cli.js reset-2fa <username>
```

`node server/cli.js reset-password <username> <new password>` sets a new password the same way.

## Moving from Wallos

1. In Wallos's data folder, find `wallos.db` (in Docker it's usually in the `db` volume).
2. In Tally, open **Settings → Import & export → Move over from Wallos** and choose the file.
3. If your Wallos had several accounts, type the username to bring over first.

Subscriptions, prices, billing cycles, next payment dates, categories, payment methods, household members, currencies and rates, notes, websites, reminder settings and cancelled subscriptions all come across. Uploaded logos don't, but services Tally knows by name get theirs. Add any others again if you want them. Your Wallos install is only read, never changed.

## API

Create a key under **Settings → Integrations**, then send it as a bearer token:

```bash
curl -H "Authorization: Bearer tly_..." http://localhost:8080/api/subscriptions
```

| Method and path | What it does |
| --- | --- |
| `GET /api/subscriptions` | All subscriptions, with monthly cost, days until renewal and flags. |
| `POST /api/subscriptions` | Add one (`name`, `price`, `currency`, `interval_unit`, `interval_count`, `next_payment`, `service`, …). Also: `trial_end` and `trial_price`; `notify` and `reminder_days` (like `[7, 1]`); `cancel_url`; `split` (`equal` or `amounts`) with `shares` (`[{ "member_id": 1, "amount": 5 }]`, `null` for you). |
| `GET`, `PUT`, `DELETE /api/subscriptions/:id` | Read, change or delete one. |
| `POST /api/subscriptions/:id/pay` | Log the due payment and move to the next date. |
| `POST /api/subscriptions/:id/cancel` | Cancel now or on `date`; `notify` turns its reminder on or off. |
| `POST /api/subscriptions/:id/pause` | Pause it, until `resume_at` if given. |
| `POST /api/subscriptions/:id/resume` | Make it active again. |
| `POST /api/statement` | Send a bank's CSV as the body; returns the repeating payments it finds. Adds nothing. |
| `GET /api/summary?limit=5` | Totals, budget and the next payments, for widgets. Also works with the read-only key. |
| `GET /api/dashboard`, `/api/stats`, `/api/calendar?month=YYYY-MM` | The numbers behind each screen. |
| `GET /api/export`, `/api/export.csv` | Backup as JSON or CSV. |

For a widget or dashboard, create a **read-only key** instead: it can read your subscriptions and the numbers behind each screen, but can't change anything, export, or open your settings. [Showing Tally in Home Assistant](docs/home-assistant.md) has a ready-made example.

## Development

```bash
npm run dev     # restarts on changes
npm test        # 122 tests: billing math, API, permissions, imports, bank statements, services, reminders, email, 2FA, push encryption, demo mode
```

Accessibility checks run the app in a real browser: [axe](https://github.com/dequelabs/axe-core) scans every screen for WCAG 2.2 A and AA failures, and scripted checks cover keyboard use, focus, announcements and narrow screens. They need Playwright, which is kept in `test/browser` so Tally itself still has no packages to install.

```bash
npm ci --prefix test/browser                                  # once
npm exec --prefix test/browser -- playwright install chromium # once
npm run test:a11y
```

The server is plain Node.js (`node:http` and the built-in `node:sqlite`) in `server/`. The interface is HTML, CSS and JavaScript modules in `public/`, with no build step. Colors are defined once at the top of `public/app.css`.

The service list lives in `scripts/build-services.mjs`. To add one, edit the list and rebuild it from the [Simple Icons](https://simpleicons.org) package:

```bash
npm pack simple-icons@16.42.0 && tar xzf simple-icons-16.42.0.tgz
node scripts/build-services.mjs ./package
```

Cancellation pages are in `CANCEL_PAGES` in the same script. Only add a link you've checked on the provider's own site.

## License

[MIT](LICENSE)

Service logos come from [Simple Icons](https://github.com/simple-icons/simple-icons) (CC0; the GitHub Copilot icon is MIT). Names and logos are trademarks of their owners, used only to identify each service; Tally isn't affiliated with or endorsed by them.
