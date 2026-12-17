# RoadHand
Centralized Carrier, Dispatcher, and Driver app.

Web app built with React + Vite + TypeScript on Supabase (auth, Postgres with row-level security, Realtime).

## Getting started

```bash
npm install
cp .env.example .env.local   # then fill in your Supabase URL and publishable key
npm run dev
```

Open the printed URL, create an account, and set up your carrier. The first user becomes the carrier **owner**.

## Roles

| Role | Where they work | Can do |
| --- | --- | --- |
| Owner | Office (web) | Everything in their carrier: invite dispatchers, see every load and dispatcher, approve time corrections, company settings |
| Dispatcher | Office (web) | Manage their own drivers and loads, email brokers, handle driver requests, clock hours, work assigned tasks |
| Driver | Driver app (phone browser) | Follow their loads step by step, scan paperwork, send requests, chat; English, Amharic, Spanish or Arabic |

All access rules are enforced in the database (row-level security), not just in the screens.

## Office pages

- **Status monitor** – loads by stage (Dispatched → At Pickup → Loaded → At Consignee → Empty), date filters, waiting requests
- **Schedule** – week calendar: each driver's loads by day, where they are now, time off (home time, vacation, sick); hover a load for pickup/delivery details, click an empty day to mark a driver off
- **Tasks** – owners assign tasks to dispatchers
- **Load manager** – create, edit and search loads; each load has details, status history, documents, broker email thread and driver requests
- **Rate confirmations** – upload a rate con, fill in the details beside it, create the load with the document attached
- **Document hub** – BOL / POD / RC files by load, send to broker
- **Accessory requests** – detention, layover, lumper and other requests from drivers
- **Broker emails** – one thread per load; send straight from RoadHand with documents attached (from the shared dispatch inbox, copy to that inbox, CC owner optional), or open in your mail app; broker replies can be logged
- **Drivers** – roster, invite drivers to the app, **Driver view** to act for a driver (recorded on their behalf)
- **Chats** – group chats the owner creates for dispatchers and drivers
- **Time clock** – server-stamped clock in/out with optional location, correction requests the owner approves
- **Team** – invite dispatchers; request/approve read-only access to another dispatcher's portal
- **Reports** – loads for a date range, grouped by dispatcher or driver, download PDF or spreadsheet (CSV)
- **Activity** – who did what and when
- **Settings** (owner) – CC owner on broker emails, shared dispatch inbox, email notification choices

To add a page, add an entry to `PAGES` in `src/App.tsx`.

### Not connected yet
These work in a manual mode until the services are connected:
- **Gmail** for the shared inbox (sending and syncing replies automatically)
- **AI document reading** to fill in rate confirmations automatically
- **Email provider** to send the notification emails chosen in Settings

## Database

Migrations live in `supabase/migrations/`. Apply with the Supabase CLI (`supabase db push`) or paste into the SQL editor.

Key database functions the app calls:

- `set_load_status(p_load, p_status, p_on_behalf)` – status changes by the driver, or by a dispatcher (optionally on the driver's behalf); history and activity are recorded automatically

- `create_carrier(p_carrier_name, p_owner_name)` – first-time setup for an owner
- `get_invite(p_token)` / `accept_invite(p_token)` – show and accept an invite link (token + matching email required)
- `set_task_status(p_task, p_status)` – the only way dispatchers change a task
- `clock_in()` / `clock_out()` – dispatcher time clock (server-stamped)
- `decide_clock_edit(p_request, p_approve, p_note)` – owner approves/denies a time correction request

## Supabase settings

### Sending broker email

The `send-email` Edge Function (`supabase/functions/send-email`) sends through [Resend](https://resend.com). Verify your domain in Resend, store the key as the Edge Function secret `RESEND_API_KEY` (never in the app or repo), and set the shared dispatch inbox in Settings to an address on that domain. The function checks the user's permissions with database rules before sending.

In **Authentication → URL Configuration**, set the Site URL to where the app is hosted and add your dev URL (e.g. `http://localhost:5173/**`) to Redirect URLs, so email-confirmation links come back to the app with the invite intact.
