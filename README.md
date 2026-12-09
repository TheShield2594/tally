<div align="center">
  <img src="public/assets/logo.svg" width="72" alt="">
  <h1>Tally</h1>
  <p><strong>A self-hosted subscription tracker.</strong><br>Every recurring payment in one place: what it costs, when it renews, and what cancelling has saved you.</p>
</div>

![Overview, dark theme](docs/screenshots/overview-dark.png)

Tally is a new app written from scratch. It doesn't use code from other subscription trackers, and it's MIT licensed. If you're coming from Wallos, you can bring your data across in one step (see [Moving from Wallos](#moving-from-wallos)).

## Features

- **Subscriptions.** Daily, weekly, monthly or yearly billing, every N periods, plus one-time purchases. Billing on the 31st stays on the last day of shorter months.
- **Automatic or manual renewal.** Automatic renewals are logged as payments when their date passes. Manual ones show as overdue until you **Mark as paid**.
- **Overview.** Monthly and yearly cost, what's left to pay this month, a budget gauge, the next 30 days, and anything that needs a look: overdue bills, price rises, trials ending, cancellations coming up.
- **Savings.** Cancel with a date and Tally counts the payments you didn't make: "You've saved $312 this year by cancelling 4 subscriptions."
- **Price history.** Changing a price records it and flags "Price went up" for 90 days.
- **Free trials** and **planned cancellations**, with reminders.
- **Calendar** month view, and a private iCalendar feed for Apple Calendar, Google Calendar or Outlook.
- **Insights.** Spending by month (logged and expected), by category, by person and by payment method; most expensive subscriptions.
- **Reminders** by email (SMTP), ntfy, Discord, Slack/Mattermost, Telegram, Gotify, Pushover or any JSON webhook.
- **Several currencies**, with rates fetched from Frankfurter (no key needed) or set by hand.
- **Households**: track who pays for what. **Several users**, each with their own data.
- **Import and export**: Wallos database, Tally JSON backup, CSV.
- **API keys** for scripts and home automation.
- **Light and dark themes**, keyboard friendly (`n` adds a subscription), installable as an app on phones and desktops.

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
      - ./data:/data
```

```bash
docker compose up -d
```

Open http://localhost:8080 and create the first account. It becomes the admin.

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
| `RATES_URL` | `https://api.frankfurter.dev/v1` | Exchange-rate service (Frankfurter-compatible). |

## Moving from Wallos

1. In Wallos's data folder, find `wallos.db` (in Docker it's usually in the `db` volume).
2. In Tally, open **Settings → Import & export → Move over from Wallos** and choose the file.
3. If your Wallos had several accounts, type the username to bring over first.

Subscriptions, prices, billing cycles, next payment dates, categories, payment methods, household members, currencies and rates, notes, websites, reminder settings and cancelled subscriptions all come across. Logos don't; add them again if you want them. Your Wallos install is only read, never changed.

## API

Create a key under **Settings → Integrations**, then send it as a bearer token:

```bash
curl -H "Authorization: Bearer tly_..." http://localhost:8080/api/subscriptions
```

| Method and path | What it does |
| --- | --- |
| `GET /api/subscriptions` | All subscriptions, with monthly cost, days until renewal and flags. |
| `POST /api/subscriptions` | Add one (`name`, `price`, `currency`, `interval_unit`, `interval_count`, `next_payment`, …). |
| `GET`, `PUT`, `DELETE /api/subscriptions/:id` | Read, change or delete one. |
| `POST /api/subscriptions/:id/pay` | Log the due payment and move to the next date. |
| `POST /api/subscriptions/:id/cancel` | Cancel now or on `date`. |
| `GET /api/dashboard`, `/api/stats`, `/api/calendar?month=YYYY-MM` | The numbers behind each screen. |
| `GET /api/export`, `/api/export.csv` | Backup as JSON or CSV. |

## Development

```bash
npm run dev     # restarts on changes
npm test        # 30 tests: billing math, API, permissions, imports, reminders, email
```

The server is plain Node.js (`node:http` and the built-in `node:sqlite`) in `server/`. The interface is HTML, CSS and JavaScript modules in `public/`, with no build step. Colors are defined once at the top of `public/app.css`.

## License

[MIT](LICENSE)
