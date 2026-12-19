# Private QA worker pilot

Build Dockerfile.qa-worker from the API root as a separate Coolify application. Do not start it on the shared host until an isolated pilot passes. No public domain, exposed port, service database, Docker socket or external browser service. Use one replica with one active lease. Start with 1 CPU, 2 GiB RAM, 256 PIDs, 512 MiB shared memory, a 512 MiB /tmp tmpfs, init and a writable private quota-limited /evidence volume owned by uid 1000. Run as node with Chromium sandbox enabled. Use a user-namespace-capable host and Playwright's restricted seccomp profile permitting Chromium namespace creation. Never use privileged mode or disable the sandbox to make a pilot pass. Limit egress at the host to the API and the fixed test origin. Deny metadata, internal and unrelated destinations including DNS rebinding paths. Use a dedicated in-house VM if these controls cannot be guaranteed.

Keep scheduling disabled and the worker scaled to zero until isolation, load and rollback evidence is approved. Never mount a browser profile. Provide QA_WORKER_API (HTTPS base including any prefix, no trailing slash) and QA_RUNNER_TOKEN (shared bearer secret). Mount /config/recipes.json read-only. Each entry binds an operator-reviewed immutable revision to one persona and exact first test origin. Use actual IDs, targets and grant operations from that revision. This example assumes a linear graph and isolated guest setup.

```json
[{
  "projectId": "project-id",
  "environmentId": "environment-id",
  "revisionId": "revision-id",
  "persona": "guest",
  "setupRef": "fresh",
  "origin": "https://test.example.org",
  "steps": {
    "open": {"action":"navigate","target":"home","path":"/","expect":{"selector":"p","text":"Ready"}},
    "order": {"action":"click","target":"checkout","selector":"button","effect":{"method":"POST","path":"/orders","operation":"create"},"waitMs":200,"expect":{"selector":"p","text":"Ordered"}},
    "done": {"action":"pass","target":"receipt","expect":{"selector":"p","text":"Ordered"}}
  }
}]
```

Deploy the API first. Every private claim must include reviewedSteps from the pinned revision. Exactly one recipe must match all six pins. Include every step and match its action, target, expected text and single declared write operation exactly. Include a pass assertion and an explicit selector or exact role and name for interactive controls. Omit reviewedPages for geometry only. For screenshots, list each exact path once with an explicit mask array of selectors. Missing runtime mask matches suppress pixels. Use only canonical same-origin paths. HTTPS is required except for the local 127.0.0.1 pilot.

For fill and select use inputRef with a worker-local QA_INPUT_* synthetic variable. Isolate worker inputs by project and persona. Literal values and QA_SECRET_* references are refused because the current claim has no scoped credential grant. Use nextStepId for explicit edges. Optional check accepts path, status and exact body for an approved read-only GET. Use synthetic non-secret values only. Never put credentials in recipes. No production, redirects or WebSockets. Assisted steps still require an approved decision. Allow only trusted origins with inert static GET assets. The worker blocks API calls outside the declared effect and permits one matching POST, PUT or PATCH. Browser actions require submit permission in addition to the matching effect grant. Unknown, expired or lost contexts fail closed. Server fixture handles are echoed after a clean session reset. A manual checkpoint parks a live context for 150 seconds, leaving one slot for a sibling. No disk session restore or replay of uncertain operations.

Each maskedFrameRef names a private JSON clip of up to four geometry frames (rectangles in CSS pixels at 1280 by 720). No raw pixels or input data. For on-demand viewing a trusted volume reader writes the expiry in epoch milliseconds to RUN_ID.watch and follows RUN_ID.live for the current clip name. Do not expose this volume publicly. Set a quota and prune expired clips per the test evidence retention policy. This file interface requires a separate authenticated viewer adapter.

For the non-production pilot, run the self-check with the built image and scripts mounted read-only. Sample docker stats for CPU, RAM and block I/O, tmpfs and evidence usage with df, wall time for checkout and adjacent service p95 latency and errors before and during repeated runs. Include an idle manual checkpoint, blocked redirect and disk pressure. Stop if existing service health regresses, limits are hit or isolation fails. Record the measurements before enabling any shared placement or additional capacity.

For rollback, stop new claims by scaling the worker to zero, revoke its token, inspect unfinished attempts and reconcile any uncertain orders before retry. Retain private evidence and roll back to the previous pinned image and matching recipe set. No database rollback is needed for this worker.

Mount the same reviewed /config/recipes.json read-only on the API and worker. Keep QA_SCHEDULES_ENABLED=false on the API until the isolation checks pass. Only true enables dispatch. Daily and weekly schedules use PostgreSQL local wall time, choosing standard time at ambiguous transitions and shifting nonexistent times forward. Pausing prevents future dispatches and leaves existing runs intact.
