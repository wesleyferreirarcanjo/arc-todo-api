import { BadRequestException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { operations, type QaEnvironment } from '../qa-runs/environment.entity';

export function allowsFixtureSetup(env: QaEnvironment, origin: string, workflowId: string, accountId: string) {
  return env.kind === 'test' && origin.startsWith('https://') && new URL(origin).origin === origin &&
    env.origins.includes(origin) && env.grants.some(g =>
      g.origin === origin && g.workflowId === workflowId && g.accountId === accountId &&
      Array.isArray(g.operations) && (['setup', 'create', 'delete'] as const).every(op => g.operations.includes(op)));
}

export interface TestEnvironmentInput {
  environmentRef?: string;
  origin: string;
  deployedBuild: string;
  grants: Pick<QaEnvironment['grants'][number], 'workflowId' | 'accountId' | 'operations' | 'reviewedPages' | 'film'>[];
}

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= max;

/** Checks the request and puts every grant on the one test origin. */
export function parseTestEnvironment(input: TestEnvironmentInput) {
  const need = (ok: unknown, message: string) => {
    if (!ok) throw new BadRequestException(message);
  };
  const { environmentRef, origin, deployedBuild, grants } = input ?? {};
  need(environmentRef === undefined || isUUID(environmentRef), 'Unknown environment');
  let url: URL | undefined;
  try {
    url = new URL(origin);
  } catch {
    /* reported below */
  }
  need(url?.protocol === 'https:' && url.origin === origin, 'Use the exact https origin of the test site');
  need(text(deployedBuild, 200), 'Name the deployed build');
  need(Array.isArray(grants) && grants.length <= 300, 'Invalid grants');
  const seen = new Set<string>();
  const checked = grants.map((g) => {
    need(isUUID(g?.workflowId) && text(g.accountId, 100), 'Each grant needs a workflow and a persona');
    need(Array.isArray(g.operations) && g.operations.length && g.operations.every((o) => operations.includes(o)), 'Unknown operation');
    const pages = g.reviewedPages ?? [];
    need(Array.isArray(pages) && pages.length <= 100 && pages.every((p) =>
      text(p?.path, 500) && p.path.startsWith('/') && !p.path.includes('*') &&
      Array.isArray(p.mask) && p.mask.length <= 50 && p.mask.every((m) => text(m, 300))),
    'Each reviewed page needs an exact path and a mask list');
    need(g.film === undefined || (typeof g.film === 'boolean' && (!g.film || pages.length)), 'Filming needs reviewed pages');
    const id = `${g.workflowId}:${g.accountId}`;
    need(!seen.has(id), 'One grant per workflow and persona');
    seen.add(id);
    return { workflowId: g.workflowId, accountId: g.accountId, origin, operations: [...new Set(g.operations)],
      ...(pages.length && { reviewedPages: pages.map(({ path, mask }) => ({ path, mask })) }), ...(g.film && { film: true }) };
  });
  return { environmentRef, origin, deployedBuild, grants: checked };
}
