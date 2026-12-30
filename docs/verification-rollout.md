# One-board verification rehearsal

This HOLD covers the verification engine, persisted plans, enrollment and automated decisions. The separately approved [manual Assisted view](../coolify.md#manual-assisted-view) reads existing task data. Its project flag cannot enable rehearsal routes, supply evidence or change the Classic engine policy.

**Live decision — HOLD.** The pinned [7.1 evidence](verification-pilot.json) compared a working and a broken synthetic case. Both agreed with their scripted reference, with zero false passes, false failures, disagreements or untested cases. Capacity stopped after one sample. Volume remains inconclusive. Human judgments, actual labor savings, installed clients and live inventory remain unverified. The report permits only this isolated rehearsal. No deployed provider, production test, activation, cleanup, installation or global switch is part of this procedure.

## Reproduce locally

Use disposable checkouts with local PostgreSQL binaries and the locked Node dependencies. From the API checkout run the following commands.

```powershell
npm run build
if ($LASTEXITCODE) { throw 'API build failed' }
foreach ($id in '4-3','6-2','7-2') {
  node scripts/verification-$id.self-check.js
  if ($LASTEXITCODE) { throw $id }
}
```

From the web checkout run `npm test -- src/components/TaskBoard.verification.test.tsx` and `npx --no-install tsc --noEmit`. The API check creates two random boards on a temporary loopback cluster and injects a server-only grant for one. The UI test uses mocked responses. The application has no enrollment provider by default.

Rehearsed on API base `3c7969c2223fec059c8ee43f876a9968456d29f6` and web base `145efd0b8d9802f49355dae02c5e0e29761fb2fb` with the 7.2 changes. Keep the rehearsal pins for skill source `ff0850561ca9fd852e5160a7751cc8af40f89722` (uninstalled), MCP `679306aec8651d79c00fa8d662ca3ccdd814c0e0` and extension meta `8409d8921c25ee0a5fb5769dc7009512a2b80787`. The report digest covers the complete parsed JSON including test revisions and the HOLD. Do not regenerate a pin to bypass a failure. Preserve existing session versions. See [rollback](verification-rollback.md) for prior readers and restoration checks.

## Owner procedure

1. Name one active synthetic project, its owner, one untouched control and an explicit set of relevant families. Exclude the entire protected project before task enumeration, including all descendants, generated work, activity and artifacts. Skip uncertain ownership, obsolete or abandoned work, any ongoing activity and incomplete families regardless of age. Keep every subsequent board untouched until the current board is stable and separately approved.
2. Record the Classic before-image, epoch, family and queue versions, backup and recovery receipt, approved pins and owner. Require verified Classic fallback, successful rollback, zero unresolved differences and a zero-error limit. The fixture supplies synthetic attestations only. Missing or changed evidence stops application.
3. In **Preview upgrades**, choose only reviewed families. **Preview changes** submits the selection and revision to POST `/projects/{projectId}/qa-runs/verification/preview`. Keep the returned review ID. POST to the sibling `/enrollment` with `{previewId: reviewId, expectedEpoch}` for the dry run. Inspect selected, skipped and conflicting cards. **Confirm selection** adds `confirm: true` for the same owner, board and epoch. An edit, new job or agent, changed parent or producer, stale epoch, existing plan or unresolved conflict stops the selection as a unit. Refresh and review from scratch.
4. Preserve each enrollment ID and plan revision. The rehearsal verifies that only selected roots receive plans, the control and task records stay identical and journal failure rolls the plan insert back. After interruption, check the same preview without confirmation. If no receipt exists, repeat the original confirmed request only after reviewing the current dry run. A committed request returns its receipt without duplicate plans.
5. **Undo** adds `undo: enrollmentId` to the confirmed request for a single card. Check its before-image, original checklist, status, evidence, history and unaffected sibling plan. Repeating undo leaves it removed. A changed family or plan prevents removal. Stop and reconcile any conflict or rollback failure with the owner. Never overwrite newer work. Keep the review and journal for audit.

## Separate release decisions

Stay in Classic. A future release requires a new accepted pilot, proven production bindings, fresh restore rehearsal and signed project-specific decisions recording owner, scope, versions, error limits, receipts and time. Request independent approval at each stage, first for shadow observation, then Assisted and finally Automated. Shadow is an observation step, not a persisted mode. Stop at any false pass, unexplained mismatch, failed fallback, stale pin or inconclusive result. Follow the rollback guide before reconsidering a stage. The rehearsal denies promotion and confers no live authority.
