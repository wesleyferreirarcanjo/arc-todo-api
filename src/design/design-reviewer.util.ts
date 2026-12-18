import assert from 'node:assert/strict';

export const REVIEW_STATUSES = ['none', 'approved', 'changes_requested'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];
export const REVIEW_FILTERS = [...REVIEW_STATUSES, 'changed_since_approval'] as const;
export type ReviewFilter = (typeof REVIEW_FILTERS)[number];

/** Who wrote a page through ops: the agent's product name and the task it works on. */
export interface DesignWriter {
  agentName?: string;
  taskRef?: string;
}

/** BR-DESIGN-19: the stored review columns for a person's status change; `none` clears all. */
export function reviewFields(
  status: ReviewStatus,
  note: string | undefined,
  pageVersion: number,
  userId: string,
  now: Date,
) {
  if (status === 'none') {
    return { reviewStatus: status, reviewNote: null, reviewedVersion: null, reviewedBy: null, reviewedAt: null };
  }
  return {
    reviewStatus: status,
    reviewNote: status === 'changes_requested' ? note?.trim() || null : null,
    reviewedVersion: pageVersion,
    reviewedBy: userId,
    reviewedAt: now,
  };
}

/** `changed_since_approval` = approved and edited after the approval. */
export function matchesReview(
  page: { review_status: string; reviewed_version: number | null; version: number },
  filter?: ReviewFilter,
) {
  if (!filter) return true;
  if (filter === 'changed_since_approval') {
    return page.review_status === 'approved' && page.version > (page.reviewed_version ?? 0);
  }
  return page.review_status === filter;
}

if (require.main === module) {
  const now = new Date(0);
  assert.deepEqual(reviewFields('approved', 'ignored', 5, 'u', now), {
    reviewStatus: 'approved', reviewNote: null, reviewedVersion: 5, reviewedBy: 'u', reviewedAt: now,
  });
  assert.equal(reviewFields('changes_requested', ' fix it ', 5, 'u', now).reviewNote, 'fix it');
  assert.equal(reviewFields('changes_requested', '  ', 5, 'u', now).reviewNote, null);
  assert.deepEqual(reviewFields('none', 'x', 5, 'u', now), {
    reviewStatus: 'none', reviewNote: null, reviewedVersion: null, reviewedBy: null, reviewedAt: null,
  });
  const approvedAt5 = { review_status: 'approved', reviewed_version: 5 };
  assert.ok(matchesReview({ ...approvedAt5, version: 5 }, 'approved'));
  assert.ok(!matchesReview({ ...approvedAt5, version: 5 }, 'changed_since_approval'));
  assert.ok(matchesReview({ ...approvedAt5, version: 6 }, 'changed_since_approval'));
  assert.ok(!matchesReview({ review_status: 'changes_requested', reviewed_version: 5, version: 6 }, 'changed_since_approval'));
  assert.ok(matchesReview({ review_status: 'none', reviewed_version: null, version: 1 }));
}
