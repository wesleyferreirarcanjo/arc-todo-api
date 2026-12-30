# Coolify — arc-todo API

NestJS API deployed in Coolify project **`arc-todo`** on server **`main`** (`201.23.65.113`).

## Dormant QA release

Keep `ARC_QA_VERIFICATION` off. Only an isolated rehearsal may set it to `on`.
For this release set `ARC_SKIP_TASK_BOOT_SWEEP=1` before deployment to skip the immediate board cycle and evidence/log maintenance sweeps. Both hourly intervals continue normally. Once the replacement is healthy and the rollout is complete, remove the temporary setting from Coolify without restarting the service. The next normal restart restores startup sweeps.

## Project

| Field | Value |
| --- | --- |
| Coolify project name | `arc-todo` |
| Coolify project UUID | `qzmm8hhki6jz02yrrc21zung` |
| Environment | `production` (`oqofaco0eved39jqee22w7jo`) |
| Server UUID | `r9rokxstz1zlccajjxyenk93` |
| Destination UUID | `wchjqtdyj949s0ale2zofwgd` |

## This application

| Field | Value |
| --- | --- |
| Coolify resource name | `arc-todo-api` |
| Application UUID | `lmsx2avrg1k29ex12w6e3gce` |
| Repository | [wesleyferreirarcanjo/arc-todo-api](https://github.com/wesleyferreirarcanjo/arc-todo-api) |
| Branch | `main` |
| Build pack | Dockerfile |
| Dockerfile | `/Dockerfile` |
| Public URL | `https://lmsx2avrg1k29ex12w6e3gce.201.23.65.113.sslip.io` |
| Health check | `GET /health` → `{ "status": "ok" }` |

### Build / run

| Step | Command |
| --- | --- |
| Build | `docker build -f Dockerfile .` |
| Start | `node dist/main.js` |
| Port | `3000` |

## Related resources

| Resource | UUID | Notes |
| --- | --- | --- |
| PostgreSQL `arc-todo-postgres-pgvector` | `x420nshn1p0cjzlhomi0cbnk` | Private; internal host `x420nshn1p0cjzlhomi0cbnk:5432`; image `pgvector/pgvector:pg16` |
| MinIO `arc-todo-minio` | `jsx5tkzb1b8hj5oz0ydt491u` | Private; internal host `minio-jsx5tkzb1b8hj5oz0ydt491u:9000` |
| Frontend `arc-todo-web` | `ifo33mi1s8efs8myb5g441vh` | `https://ifo33mi1s8efs8myb5g441vh.201.23.65.113.sslip.io` |
| MCP `arc-todo-mcp` | `qv9bek5he3ns8upu71rphbrc` | `https://qv9bek5he3ns8upu71rphbrc.201.23.65.113.sslip.io/mcp` |
| Chatbot `arc-todo-chatbot` | `nyagev0aqp4qow1zri6wise5` | `https://nyagev0aqp4qow1zri6wise5.201.23.65.113.sslip.io` |
| RAG `arc-todo-rag` | `tqfgi4rhtndy3xtgdep04xnd` | `https://tqfgi4rhtndy3xtgdep04xnd.201.23.65.113.sslip.io` |

## Environment variables (production)

Secrets are stored in Coolify only. Do not commit real values.

| Variable | Purpose |
| --- | --- |
| `PORT` | `3000` |
| `DB_HOST` | Postgres internal hostname (`x420nshn1p0cjzlhomi0cbnk`) |
| `DB_PORT` | `5432` |
| `DB_USERNAME` | `arc_todo` |
| `DB_PASSWORD` | *(redacted — Coolify secret)* |
| `DB_DATABASE` | `arc_todo` |
| `JWT_SECRET` | *(redacted — Coolify secret)* |
| `JWT_EXPIRES_IN` | `7d` |
| `ADMIN_USERNAME` | `admin` |
| `ADMIN_PASSWORD` | *(redacted — Coolify secret)* |
| `ADMIN_SSO_ASSIGN` | Google email for admin `sso_assign` (e.g. operator Gmail) |
| `GOOGLE_CLIENT_ID` | Google OAuth Web client ID (ID token audience) |
| `AUTH_SSO_ONLY` | `true` in production (blocks password `POST /auth/login`) |
| `CORS_ORIGIN` | Frontend URL (`https://ifo33mi1s8efs8myb5g441vh.201.23.65.113.sslip.io`) |
| `NODE_ENV` | `production` |
| `DB_MIGRATE_ON_START` | `true` (runs pending TypeORM migrations before the app starts) |
| `DB_SYNCHRONIZE` | `false` (do not enable in production) |
| `MINIO_ENDPOINT` | Internal MinIO hostname (`minio-jsx5tkzb1b8hj5oz0ydt491u`) |
| `MINIO_PORT` | `9000` |
| `MINIO_USE_SSL` | `false` |
| `MINIO_ACCESS_KEY` | `arc_todo_minio` |
| `MINIO_SECRET_KEY` | *(redacted — Coolify secret)* |
| `MINIO_BUCKET` | `arc-todo` |
| `MINIO_MAX_UPLOAD_BYTES` | `104857600` (100 MB) |
| `R2_ACCOUNT_ID` | `c4498065dc1dad759694fc37444c004b` (wesleyferreirarcanjo@gmail.com) |
| `R2_ACCESS_KEY_ID` | *(redacted — Coolify secret; token name `arc-todo-media`)* |
| `R2_SECRET_ACCESS_KEY` | *(redacted — Coolify secret)* |
| `R2_BUCKET` | `arc-todo-media` (private R2; images and videos) |
| `VAPID_PUBLIC_KEY` | Web Push VAPID public key (shared with clients via `GET /push/vapid-public-key`) |
| `VAPID_PRIVATE_KEY` | Web Push VAPID private key *(redacted — Coolify secret; never expose to web)* |
| `VAPID_SUBJECT` | VAPID contact URI, e.g. `mailto:wesleyferreirarcanjo@gmail.com` |

## Manual Assisted view

Set `ASSISTED_PROJECT_IDS` on the API runtime only. The owner approved these 15 project UUIDs on 2026-12-30. The list is explicit because projects have no active flag. New projects stay in Classic until approved. An empty list or any invalid UUID disables the view. FotoEntrega and Arjus are excluded by ID, acronym and normalized name even if listed.

```dotenv
ASSISTED_PROJECT_IDS=19ddb729-90ce-4d00-8374-7e15745cb39e,c9753c83-f6c4-47c6-bb1b-f9eee9503696,a1cac695-53f2-47c3-9b27-002e6e9d9063,95969c36-922e-4f3c-9769-b589a96dd2ea,82417f25-f317-4fca-9c98-ee35a359d141,053c992e-75ce-4588-b557-3a3e66e8eeb9,302b2bb6-1608-406d-ba08-2f3f17a19567,599c25d5-c8ea-4435-abd9-e511ed39609b,d576e04d-f683-4b88-a374-0aab28a4be10,81eb86a9-2b69-401f-8a5a-a08c5d10e9c2,8c96623f-8c45-4021-ba7f-3653210f2034,bc7d3850-8aab-47ca-8ee8-c26c3b9dac5d,a97fe26b-ee4a-430b-be34-58014a354047,ea8b856d-2518-4289-8c09-2067281367a2,aa5f1eb3-c368-4e8a-b2c4-905d19f79035
```

Keep `ARC_QA_VERIFICATION=off` and use `ARC_SKIP_TASK_BOOT_SWEEP=1` during the release and rollback. Redeploy API replicas, check Coolify health and `GET /health`, then inspect `assistedEnabled` on authenticated `GET /organizations/:orgId/projects` without querying any tasks. Only approved projects should return true. The web app separately checks individual cards. This view grants no engine access and writes no data. See the [engine release hold](docs/verification-rollout.md).

To roll back, clear `ASSISTED_PROJECT_IDS`, redeploy all API replicas and repeat the same checks. Confirm every project reports false and reload the web app for Classic. No database reversal is needed.

## Scoped fictional Inbox review

This API runtime grant is off by default. Leave the keys blank unless the owner approves isolated reviews. Keep broad QA verification off. Clear both task settings and redeploy to disable it.

| Key | Scope |
| --- | --- |
| `ARC_REVIEW_TASK_ID` | UUID of the single disposable review card |
| `ARC_REVIEW_TASK_IDS` | Optional replacement for the single ID. Comma-separated list of up to 50 task UUIDs in the same project for the same actor. Invalid lists disable access. |
| `ARC_REVIEW_PROJECT_ID` | UUID of the project owning that card |
| `ARC_REVIEW_USER_ID` | UUID of the signed-in reviewer |
| `ARC_REVIEW_ORIGIN` | Exact trusted web origin for the card launch |
| `ARC_REVIEW_BUILD` | `postinfinito-inbox-v1` only after publishing the isolated app and extension 0.17.15. Earlier builds cannot launch. |

## Optional Clef checkpoints

Leave `QA_CLEF_FREE_ACCOUNTS` unset until release approval, encrypted transfer and free-only eligibility are all confirmed. The API ignores legacy `QA_CLEF_ACCOUNT_ID` and `QA_CLEF_TOKEN`. Remove both before rollout so reverting the image cannot restore a fallback.

1. Before installation and renewal, confirm Workers Free on the dashboard for slots 2, 4, 5 and 6. Exclude 1 and 3. Check expiry and the provider's daily cutoff. Each uncached request checks the active token and a complete subscription listing. Cloudflare can omit the default Workers plan. Only accept an explicit Workers Free plan or the exact reviewed inventory for that slot in `clef-eligibility.ts`. Disable before any plan change and review any inventory drift. Never enable prepaid gateway billing.
2. Load each approved slot separately with `%LOCALAPPDATA%/ArcTodo/Clef/Use-ArcClef.ps1 -Account <slot>`. Transfer the ordered JSON array of `{accountId, token}` directly from memory through an encrypted channel into a private API runtime secret. Never print values or put them in arguments, files, chat, logs, build variables or client configuration. Stop if the channel cannot protect the entire transfer. Set API runtime `QA_CLEF_MODEL=clef-flash` and `QA_CLEF_VERSION=1` for the initial release. Increment the version on model changes.
3. On authorized release, check Coolify deployment health and `GET /health`. Verify each eligible slot separately on a fresh API process with one masked opt-in checkpoint within allowance. Repeat identical input on that process and confirm a cache hit with zero additional inference calls. Run with Clef off and confirm deterministic behavior and zero provider calls. Record only health, sanitized slot eligibility and counts. The API checks 2, 4, 5, 6 in order and skips unavailable or unverified accounts before submission only. Never retry a submitted checkpoint on another account. HTTP 402/429 pauses the entire pool through UTC midnight or longer Retry-After. PostgreSQL reserves the full context against one shared 10,000-neuron UTC day, then rounds reported input usage up per request. Missing usage retains the reservation. Review Cloudflare rates and context limits before model changes. An interrupted daily lock blocks dispatch until UTC midnight. Investigate interrupted account checks before re-enabling that account. Never rotate to extend quota, force exhaustion or clear a persistent block to retry.

**Rollback:** Remove the pool, both legacy credentials and the model/version settings from every API runtime through the same protected channel. Redeploy all replicas, confirm health and check an uncached opt-in checkpoint returns unavailable with zero provider calls. Repeat the offline check. Leave disabled if any gate fails.

## Deploy order

1. Ensure `arc-todo-postgres-pgvector` is `running:healthy`.
2. Ensure `arc-todo-minio` is `running:healthy`.
3. Deploy / restart `arc-todo-api` (runs migrations and connects to MinIO on startup).
4. Deploy / restart `arc-todo-chatbot` so it can load chatbot settings from this API.
5. Deploy `arc-todo-web` after the API and chatbot URLs are known (frontend bakes `VITE_API_BASE_URL` and `VITE_CHAT_API_BASE_URL` at build time).
6. Configure chatbot settings at `/settings/chatbot` and MCP tools in the web app.
7. Deploy / restart `arc-todo-mcp` after MCP tools are configured.

## Notes

- Coolify **v4.2+** deploy is **POST** `/api/v1/deploy?uuid=lmsx2avrg1k29ex12w6e3gce&force=true`. GET fails. Cursor `user-coolify` `deploy` needs `@masonator/coolify-mcp` **2.19.4+** (reload the MCP session after upgrade).
- TypeORM migrations run automatically on startup when `DB_MIGRATE_ON_START=true`. Keep `DB_SYNCHRONIZE=false` in production.
- MinIO is internal-only; file downloads are streamed through the authenticated API, not via public MinIO URLs.
- The API auto-creates the `arc-todo` bucket on startup if it does not exist.
- R2 bucket `arc-todo-media` is private on account `c4498065dc1dad759694fc37444c004b`. Image and video bytes go there; downloads stay on the authenticated API. The token can read and write objects in that bucket only.
- Git source uses the Coolify deploy key (`private_key_uuid`: `lms2y9fjpybdznft4t7uf3td`). Repositories are public for clone access during setup.
- Chatbot provider settings are stored in PostgreSQL and exposed via `/chatbot-settings`; the chatbot service reads them at runtime.
- See [../arc-todo-web/coolify.md](../arc-todo-web/coolify.md) for the frontend Coolify reference.
- See [../arc-todo-chatbot/coolify.md](../arc-todo-chatbot/coolify.md) for the chatbot service Coolify reference.
- See [../arc-todo-mcp/coolify.md](../arc-todo-mcp/coolify.md) for the MCP server Coolify reference.
