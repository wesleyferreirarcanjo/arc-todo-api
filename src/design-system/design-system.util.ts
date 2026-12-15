import { BadRequestException } from '@nestjs/common';

export const DESIGN_REVISION_KEEP = 50;
export const DEFAULT_BREAKPOINTS = [375, 768, 1280, 1440];

const SLUG_RE = /^[a-z0-9-]{1,64}$/;

export function isValidSlug(slug: string): boolean {
  return SLUG_RE.test(slug);
}

export function assertSlug(slug: string): string {
  if (!isValidSlug(slug)) {
    throw new BadRequestException(
      'Slug must use lowercase letters, numbers and dashes (1-64 characters)',
    );
  }
  return slug;
}

/** Sorted unique list of 1-8 widths, each 240-3840. */
export function normalizeBreakpoints(list: number[]): number[] {
  const unique = [...new Set(list)].sort((a, b) => a - b);
  if (list.length > 8 || unique.length < 1) {
    throw new BadRequestException('Use between 1 and 8 breakpoints');
  }
  if (unique.some((n) => !Number.isInteger(n) || n < 240 || n > 3840)) {
    throw new BadRequestException(
      'Each breakpoint must be a whole number from 240 to 3840',
    );
  }
  return unique;
}

export function validateBoardKindStatus(
  kind: string,
  status: string | null | undefined,
): void {
  if (kind !== 'component' && kind !== 'page') {
    throw new BadRequestException('Board kind must be component or page');
  }
  if (kind === 'page' && status !== 'live' && status !== 'planned') {
    throw new BadRequestException('A page needs a status of live or planned');
  }
  if (kind === 'component' && status != null) {
    throw new BadRequestException('A component board has no status');
  }
}

/** ponytail: hard cap of 50 revisions per board; upgrade to age-based pruning if needed. */
export function revisionIdsToPrune(
  idsNewestFirst: string[],
  keep = DESIGN_REVISION_KEEP,
): string[] {
  return idsNewestFirst.slice(keep);
}

function throws(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

if (require.main === module) {
  const assert = (cond: boolean, msg: string) => {
    if (!cond) throw new Error(`design-system self-check failed: ${msg}`);
  };
  assert(isValidSlug('home-page'), 'slug ok');
  assert(!isValidSlug('Home'), 'slug uppercase');
  assert(!isValidSlug(''), 'slug empty');
  assert(!isValidSlug('a'.repeat(65)), 'slug too long');
  assert(
    JSON.stringify(normalizeBreakpoints([1440, 375, 375, 768])) ===
      '[375,768,1440]',
    'breakpoints sorted unique',
  );
  assert(
    throws(() => normalizeBreakpoints([100])),
    'breakpoint low',
  );
  assert(
    throws(() => normalizeBreakpoints([])),
    'breakpoints empty',
  );
  assert(
    throws(() =>
      normalizeBreakpoints([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => n * 300)),
    ),
    'breakpoints 9 items',
  );
  assert(
    throws(() => validateBoardKindStatus('page', null)),
    'page needs status',
  );
  assert(
    throws(() => validateBoardKindStatus('component', 'live')),
    'component no status',
  );
  validateBoardKindStatus('page', 'planned');
  validateBoardKindStatus('component', null);
  const ids = Array.from({ length: 51 }, (_, i) => `r${i}`);
  const pruned = revisionIdsToPrune(ids);
  assert(pruned.length === 1 && pruned[0] === 'r50', 'prune oldest');
  assert(revisionIdsToPrune(ids.slice(0, 50)).length === 0, 'prune none');
  console.log('design-system self-check OK');
}
