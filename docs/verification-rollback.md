# Verification rollback rehearsal

Rehearsed on 2026-12-30 against throwaway loopback PostgreSQL and synthetic clients. Activation remains blocked. No production restore, migration downgrade, global switch, job cancellation or skill installation is part of this procedure.

## Scope and inventory

Use one approved, active synthetic pilot and one unrelated control. Require a project administrator who is also the approved inventory owner for reversal. An administrator can stop even if the inventory provider is unavailable. Without that provider, stay in Classic and hold reversals. Exclude protected projects and their entire lineage, generated work and associated jobs, sessions, queues and artifacts before collecting any data. Skip dormant projects, obsolete tasks and uncertain ownership regardless of age.

Keep an access-controlled before-image of the project policy and epoch, task family versions, original QA and tick state, queue IDs and positions, worker leases, journal decision IDs, evidence and log references, pinned client and skill builds and Git test revisions. Record the backup reference and verified restore date. Check the active cycle end, retention deadline and decision recovery deadline before making changes. If any required item is missing, stop and reconcile. Never restore a database over newer work.

## Four levels

1. **Stop.** In the project controls choose Stop and confirm the project. API equivalent is PUT `/projects/{id}/qa-runs/verification` with the current mode, `stopped: true`, `expectedEpoch` and a fresh UUID `requestId`. Preserve the response and request ID. After a missed acknowledgement, reuse the exact request and verify the current epoch with GET. The rehearsal advanced 1 → 2 once, parked one dispatched branch and marked the write-permitted branch uncertain. Inspect pending runs against external receipts. Never retry an uncertain effect. Unrelated jobs must match the before-image.
2. **Return to Classic.** Choose Return to Classic and confirm. The same PUT uses mode `classic`, stopped false, the receipt epoch and a new request ID. Verify epoch 3, manual status changes and the original QA text byte for byte. New opt-in cards without original QA save a Portuguese manual checklist at creation from that plan. Later manual edits remain authoritative. Review changes to the plan manually before relying on the checklist. No ticks are generated. If instructions are absent or outdated, hold for author review.
3. **Prior release.** Keep automation fenced. Launch only isolated prior components from the matrix below. Leave additive storage intact. Pin the same approved Git revision instead of resolving the latest branch. Preserve existing sessions on their original bundle. Verify manual reads and rejected late writes before using an older reader. Use the current recovery API for compensation. A previous reader does not provide the new recovery endpoint.
4. **Selective reversal.** While stopped or Classic, choose Preview reversal. Check the task number, restored status and queue count. Select one safe completion and confirm. POST `/projects/{id}/qa-runs/verification/recovery` with only `expectedEpoch` for preview. To apply, include the selected `decisionId` and `confirm: true`. A changed epoch requires a fresh preview. After a timeout, preview again and inspect the journal. Repeating the same successful decision returns `already-reversed`. Refresh the board and verify task and queue positions. Never replay other decisions. A changed family or queue, missing evidence, uncertain run, archive or unverified scope requires manual reconciliation. Do not bypass weekly archive or age cleanup.

Resume only by separate approval after all pending effects have independent receipts, conflicts have an owner and resolution, the backup and expiry inventory is current, worker and client versions agree, scope and grants are revalidated and both the control and pilot match the expected report. Any unexplained difference keeps activation blocked.

## Reproduce locally

Use disposable source directories from each independent Git root, for example `git archive -o prior.tar 5d63c90` and extract into an empty directory. For Node projects use `npm ci --prefer-offline --ignore-scripts --no-audit` and the installed Playwright headless shell. No live credentials are needed. Build both API revisions with `npm run build`. From this API checkout run the following in PowerShell, setting `$priorApi` to the absolute extracted API directory.

```powershell
node scripts/verification-6-2.self-check.js $priorApi
foreach ($id in '1-2','1-3','2-1','3-1','6-1') {
  node scripts/verification-$id.self-check.js
  if ($LASTEXITCODE) { throw $id }
}
node scripts/qa-worker.self-check.js
```

The 6.2 check without an argument runs the same three current-API scenarios without the older process modules. With the argument, the previous TypeORM connection reads the same additive database without schema synchronization and its runner rejects late publication. The safe case restored Dev Test and both queue positions once after a forced transaction failure. A newer child edit and an uncertain external write each blocked reversal. Control jobs and evidence references remained unchanged. The 1.3 check separately ran retention and cycle advance and refused recovery after both.

| Component | Prior revision | Local evidence |
| --- | --- | --- |
| API | `5d63c90` | Built and loaded alongside current API based on `9987188`. All three Classic reads and late publication checks passed. |
| Worker | `0fd7170` | Built prior API and ran `node scripts/qa-worker.self-check.js` against local fixture. Passed without verification capability. Worker at `5d63c90` and current worker passed with the corrected capability assertion from this checkout. |
| Git tests | `5d63c90` and current | `node scripts/verification-2-1.self-check.js` resolved the original synthetic Git commit after a newer revision, and rejected inconsistent history. |
| Web | `9b471b4` | `npx --no-install vitest run src/components/TaskBoard.verification.test.tsx` passed 4 prior tests. Current controls passed 6 tests and isolated 380/1280 px rendering. |
| MCP | `5b0aee9` | `python -m pytest -q tests/test_tasks_tools.py tests/test_task_include.py` passed 38 mocked client tests in the existing MCP virtual environment. |
| Extension | meta `12830a3` | In arc-todo-extension, `npx --no-install vitest run src/workflows/review.test.ts src/overlay/sections.test.ts` passed 7 tests. |
| Skills | `0dac074` and `ff08505` | Loaded the previous create, execute and workflow SKILL.md entry points from an archive and verified their names and absence of QA 4.1 routing. In the newer archive, `node skills/arc-todo/qa/arc-todo-workflows/references/verification-check.js` passed legacy preservation, old bundle fallback and stale pin holds. |

These are local module and fixture checks. They do not authorize deployment, live pilot traffic, external writes or an agent session.

## Offline Inbox review rehearsal

From a built API checkout with sibling web and extension sources, run `node scripts/review-pilot.self-check.js`. For separate worktrees set `PILOT_WEB` and `PILOT_EXTENSION` to their absolute source directories. Set `PILOT_BROWSER=msedge` to use installed Edge instead of Playwright Chromium. Use only trusted local checkouts with dependencies already available. The command starts disposable PostgreSQL clusters and a fresh headless browser. Every page request is fulfilled from memory or denied. No server, enrolled project, persistent browser profile or installed extension is required.

The report fingerprints the two bundled clients and each displayed decision. It checks passive delivery, priority, explicit panel opening, two scripted responses, rejection, suggestion, skip, offline retry, duplicate delivery, stale inputs, cleanup and exact task and Classic queue restoration. It reuses the current API rollback scenarios above. The board and runner use separate disposable databases linked by the selected actor, project and decision identifiers. The pilot supplies the draft binding, private browser transport, launcher and synthetic Inbox DOM. It does not verify a published binding, release compatibility with an older client or native panel installation.

A successful run still reports **HOLD**. The automated Settings click cannot establish discoverability. Human assessment of priority and unaided discovery, approved evidence, real grants, installed client compatibility and a separate release decision remain outstanding.
