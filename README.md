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

| Role | Can do |
| --- | --- |
| Owner | Everything in their carrier, including assigning tasks to dispatchers |
| Dispatcher | Manage their own drivers and loads; work tasks assigned to them |
| Driver | See and update their own loads |

All access rules are enforced in the database (RLS), not just the UI.

## Tabs

- **Tasks** – Owners create tasks and assign them to dispatchers (title, details, priority, due date), filter by dispatcher, edit, cancel or delete. Dispatchers see only their tasks and move them Open → In Progress → Done. Updates appear live.

- **Team** (owners) – Invite dispatchers by name and email. You get a link to send them; they sign up with that same email and join your carrier. Pending invites can be copied or revoked and expire after 14 days.

To add a tab, add an entry to `TABS` in `src/App.tsx` with the roles that should see it.

## Database

Migrations live in `supabase/migrations/`. Apply with the Supabase CLI (`supabase db push`) or paste into the SQL editor.

Key database functions the app calls:

- `create_carrier(p_carrier_name, p_owner_name)` – first-time setup for an owner
- `get_invite(p_token)` / `accept_invite(p_token)` – show and accept an invite link (token + matching email required)
- `set_task_status(p_task, p_status)` – the only way dispatchers change a task
- `clock_in()` / `clock_out()` – dispatcher time clock (server-stamped)
- `decide_clock_edit(p_request, p_approve, p_note)` – owner approves/denies a time correction request

## Supabase settings

In **Authentication → URL Configuration**, set the Site URL to where the app is hosted and add your dev URL (e.g. `http://localhost:5173/**`) to Redirect URLs, so email-confirmation links come back to the app with the invite intact.
