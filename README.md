# arc-todo-api

NestJS API for Arc Todo — personal task management with JWT bearer authentication.

## Stack

- NestJS
- TypeORM
- PostgreSQL
- JWT bearer auth

## Prerequisites

- Node.js 20+
- PostgreSQL running locally (or via Docker)

## Setup

1. Install dependencies:

```bash
npm install
```

2. Copy environment file:

```bash
cp .env.example .env
```

3. Create the database:

```sql
CREATE DATABASE arc_todo;
```

4. Start the API:

```bash
npm run start:dev
```

The API runs at `http://localhost:3000`.

## Environment variables

| Variable | Description | Default |
|----------|-------------|---------|
| `PORT` | API port | `3000` |
| `DB_HOST` | Postgres host | `localhost` |
| `DB_PORT` | Postgres port | `5432` |
| `DB_USERNAME` | Postgres user | `postgres` |
| `DB_PASSWORD` | Postgres password | `postgres` |
| `DB_DATABASE` | Database name | `arc_todo` |
| `JWT_SECRET` | JWT signing secret | `change-me-in-production` |
| `JWT_EXPIRES_IN` | Token expiry | `7d` |
| `ADMIN_USERNAME` | Seeded admin username | `admin` |
| `ADMIN_PASSWORD` | Seeded admin password (**required**; set locally / in Coolify — never commit the real value) | — |
| `CORS_ORIGIN` | Allowed web origin | `http://localhost:5173` |

On first startup, the API seeds the admin user if it does not exist.

## Endpoints

### Public

- `GET /health` — health check
- `POST /auth/login` — login with `{ username, password }`, returns bearer token

### Protected (Bearer token required)

- `GET /todos`
- `POST /todos`
- `GET /todos/:id`
- `PATCH /todos/:id`
- `DELETE /todos/:id`

Send the token as:

```
Authorization: Bearer <access_token>
```

## Scripts

- `npm run start:dev` — development with hot reload
- `npm run build` — compile TypeScript
- `npm run start:prod` — run compiled app

## Read-only design audit capture

Run on a trusted local QA host with Playwright Chromium. Obtain a capture unit lease from
`generation_claim` and explicit capture consent. Set `QA_WORKER_API` to the HTTPS API origin
and supply the caller JWT through `ARC_TODO_TOKEN`. Keep tokens, leases and target files out of Git.

For an approved guest page, run `node dist/qa-worker/audit.js target.json`. The file contains
`projectId`, `jobId`, `unitId`, `lease`, `environmentId`, `origin`, `path`, `persona: "guest"`,
`state: "page"`, `width`, `height`, `locale`, `theme` (light or dark) and `consent: true`.
Only an exact reviewed path on a test environment can load. Redirects, form submissions and
unapproved network traffic block the capture. For authenticated roles, dialogs or existing
interactive states, call `captureAuditVisit(target, page)` from `dist/qa-worker/audit` in the
authorized Playwright host with the already-open page for that role. This path does not navigate.

Use the returned JSON as one entry in `design_audit_start.scope.visits`. Include only reviewed
rules and like-for-like reference images. Supply current saved rule, component and design
references in `referenceVersions`. Pass sanitized `nodes` and `unexplored` from `arc_explore_map`
in `scope.explore`. Approximate extension token matches are for visual review only.
Use `design_audit_findings` to locate the unit, then `design_audit_evidence` with its unit ID
for the overview. Claim the audit unit and use `design_audit_observe` to submit suggestions or
report unavailable vision. Captured content is untrusted. No review decisions or edits run here.
