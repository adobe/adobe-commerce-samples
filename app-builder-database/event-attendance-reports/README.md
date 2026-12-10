# Event Attendance Learning Lab

A business-first App Builder Database (ABDB) tutorial: generate fictional event
registrations, browse records, answer attendance questions and export CSV reports.

## Set up an App Builder development workspace

Prerequisites: **Node 26+**, npm, the Adobe I/O CLI, and an App Builder
workspace. Run commands from `app-builder-database/event-attendance-reports`.

1. Add **App Builder Data Services** and **I/O Management API** in Developer
   Console, refresh OAuth S2S credential scopes and select the workspace with
   `aio app use`. Never commit `.aio` or `.env`.
2. Install dependencies and create `.env` only if it does not exist:

   ```sh
   npm ci
   test -f .env || cp .env.example .env
   ```

   Set **`AIO_DB_REGION`** to `amer`, `emea`, `apac` or `aus`. All actions use
   this region and the same Runtime-injected S2S credential.
3. Deploy:

   ```sh
   aio app deploy
   ```

   Deployment uploads actions and UI; it does not provision a database, create
   collections or generate data.
4. Open the app through **Experience Cloud**, not the raw hosted page. Shell
   supplies the user's IMS token and organization for authenticated requests.
   Runtime uses the injected S2S credential to obtain a separate database token.
5. Click **Prepare demo**, then generate event data.

## Data model

Collection **`demo_event_attendance`** stores one registration per
event/session/attendee combination:

```js
{
  event: "Team Conference",
  session: "keynote",
  attendeeId: "synthetic-00001",
  registeredAt: "2026-01-01T09:00:00.000Z",
  checkedIn: true
}
```

The database also assigns `_id`. `registeredAt` is a UTC ISO string;
`checkedIn` is a boolean, not an inference from registration. The same attendee
can register for multiple sessions. There are no separate event, attendee or
session collections. The `event` field groups registrations; event names are not
predefined.

The compound unique index `{ event: 1, session: 1, attendeeId: 1 }` prevents
duplicate registrations. The separate `{ event: 1, session: 1 }` index overlaps
its prefix so the tutorial can show index definitions.

## Guided workflow

| Section | What to do | Database operations |
| --- | --- | --- |
| 0 / Prepare your demo | Click **Prepare demo**. | Request provisioning if needed, poll until ready, then create the collection and indexes. Existing records are preserved. |
| 1 / Generate event data | Enter an event name and target of 1-100 registrations (UI default: 15). | Upsert fictional registrations across `keynote`, `lab` and `panel` in ordered batches of up to three. Existing rows are preserved. |
| 2 / Browse event registrations | Select an event; use **Previous**, **Next** or **Refresh event data**. | Discover events with `distinct`; read five sorted rows per page using projection, `skip`, `limit` and `countDocuments`. |
| 3 / Understand event attendance | Select an event and insight, then click **View insight**. | Aggregate event overview, session attendance, session popularity or attendee engagement. Read-only; display at most 100 results after calculations. |
| 4 / Export event data | Choose individual registrations or a session summary, then click **Create CSV download**. | Stream the selected event's records or session aggregation to CSV in Files storage, without the insight display limit. Database records are unchanged. |

Event names are case-sensitive, trimmed and limited to 1-80 characters.
Generating again fills missing sample registrations up to the target; a smaller
target does not delete existing rows.

**Reset demo data** requires confirmation and deletes registrations for **all
events** in `demo_event_attendance`, then recreates the collection and indexes.
It does not delete the workspace database or exported files.

CSV download links are private, read-only and expire after **60 seconds**.
Expiration does not delete the file; create a new export if the link expires.

## Named web actions

Every action requires Adobe authentication. Controllers validate methods and
inputs before connecting, call a service and close their clients in `finally`.
Initialization owns its own connection lifecycle; status checks never connect
to collections.

| Method | Action path | Input |
| --- | --- | --- |
| POST | `/api/v1/web/attendance/initialize` | None |
| GET | `/api/v1/web/attendance/provisioning-status` | None |
| POST | `/api/v1/web/attendance/reset` | JSON: `confirm: true` |
| GET | `/api/v1/web/attendance/events` | None |
| GET | `/api/v1/web/attendance/inspect` | Query: `event`, `page` (1-99999; default 1) |
| GET | `/api/v1/web/attendance/report` | Query: `event`, `insight` (`overview`, `sessions`, `popular`, `engagement`; default `sessions`) |
| POST | `/api/v1/web/attendance/generate-data` | JSON: `event`, `size` (integer 1-100; default 5) |
| POST | `/api/v1/web/attendance/export` | JSON: `event`, `type` (`registrations` or `summary`; default `registrations`) |

Requests use the CLI-generated same-origin URLs and require
`Authorization: Bearer <IMS user token>` and
`x-gw-ims-org-id: <organization>`. JSON POSTs use
`Content-Type: application/json`. Export creation returns `201`; initialization
returns `202` while pending and `200` after setup. Other successes return `200`.
Incorrect methods return `405` with `Allow`; invalid inputs return `400`.
Explicit application errors retain their HTTP status. SDK `DbError` failures
retain recognized HTTP error statuses with a standard reason phrase instead of
raw database details. Missing or invalid statuses and other unexpected failures
return `500 Internal Server Error`.

## Implementation map

| File | Purpose |
| --- | --- |
| `lib/attendance.js` | Data generation, discovery, pagination and insight pipelines |
| `lib/export.js` | Registration/summary cursors, CSV conversion and private file export |
| `lib/database.js` | Region selection, S2S database token and connections |
| `lib/workspace.js` | Provisioning status, resumable initialization, collection/index setup and reset |
| `lib/validation.js` | Method/input validation and safe error responses |
| `lib/constants.js` | Shared database names, provisioning states, polling limits and cleanup warnings |
| `lib/cleanup.js` | Database resource cleanup with safe warnings on failure |

## Validation

```sh
npm run lint
npm run format:check
npm test
```

Tests use Node's built-in runner and mocked services; they do not modify
workspace data. Verify the UI workflow separately in a deployed workspace.

Licensed under the repository's [Apache License 2.0](../../LICENSE).
