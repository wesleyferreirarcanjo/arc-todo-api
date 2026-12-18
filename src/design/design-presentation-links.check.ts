import { HttpException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { Repository } from 'typeorm';
import { JwtStrategy } from '../auth/jwt.strategy';
import type { UsersService } from '../users/users.service';
import type { ProjectDesignPresentationLink } from './design-presentation-link.entity';
import { LOCKED, NOT_AVAILABLE, WRONG_PASSWORD, hashToken } from './design-presentation-link.util';
import { DesignPresentationLinksService } from './design-presentation-links.service';
import type { DesignPresentationsService } from './design-presentations.service';

/** Links: create, expiry bounds, unlock, lockout, uniform not-available, revoke after unlock, PDF switch (#arc-1069). */
async function run() {
  const PRES = 'a0000000-0000-4000-8000-00000000000a';
  const rows: ProjectDesignPresentationLink[] = [];
  let seq = 0;
  const byWhere = (where: Record<string, unknown>) =>
    rows.find((r) => Object.entries(where).every(([k, v]) => (r as unknown as Record<string, unknown>)[k] === v)) ?? null;
  const repo = {
    create: (x: object) =>
      ({
        id: `b0000000-0000-4000-8000-00000000000${seq++}`,
        revokedAt: null,
        failedAttempts: 0,
        lockedUntil: null,
        viewCount: 0,
        lastViewedAt: null,
        createdAt: new Date(),
        ...x,
      }) as ProjectDesignPresentationLink,
    save: async (x: ProjectDesignPresentationLink) => (rows.push(x), x),
    find: async ({ where }: { where: Record<string, unknown> }) => rows.filter((r) => r.presentationId === where.presentationId),
    findOne: async ({ where }: { where: Record<string, unknown> }) => {
      const r = byWhere(where);
      return r ? { ...r } : null;
    },
    update: async (id: string, patch: object) => void Object.assign(byWhere({ id })!, patch),
    increment: async ({ id }: { id: string }, col: 'failedAttempts' | 'viewCount', by: number) =>
      void (byWhere({ id })![col] += by),
  } as unknown as Repository<ProjectDesignPresentationLink>;
  let built = true;
  const presentations = {
    requireMember: async () => undefined,
    getBuilt: async () =>
      built
        ? { title: 'Client review', slides: [{ n: 1, w: 1440, h: 900, caption: 'Home' }] }
        : null,
    slideStream: async () => Readable.from(['png']),
    pdfStream: async () => Readable.from(['pdf']),
  } as unknown as DesignPresentationsService;
  const config = { get: () => 'test-secret' } as unknown as ConfigService;
  const svc = new DesignPresentationLinksService(repo, presentations, config);
  let clock = new Date('2026-12-18T12:00:00Z');
  svc.now = () => clock;

  const status = async (p: Promise<unknown>) => {
    try {
      await p;
      return { status: 200, message: '' };
    } catch (e) {
      assert.ok(e instanceof HttpException, String(e));
      const body = e.getResponse() as string | { message: string };
      return { status: e.getStatus(), message: typeof body === 'string' ? body : body.message };
    }
  };

  // Create: token and password only in the response; the row holds hashes.
  const made = await svc.create('u', 'o', 'p', PRES, {});
  assert.equal(made.token.length, 43);
  assert.match(made.password, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
  assert.equal(made.expires_at.getTime() - clock.getTime(), 7 * 864e5, 'default expiry is 7 days');
  const stored = JSON.stringify(rows[0]);
  assert.ok(!stored.includes(made.token) && !stored.includes(made.password));
  assert.equal(rows[0].tokenHash, hashToken(made.token));
  assert.ok(rows[0].passwordHash.startsWith('$2'));
  for (const d of [0, 31, 1.5]) {
    assert.equal((await status(svc.create('u', 'o', 'p', PRES, { expires_in_days: d }))).status, 400);
  }

  // Unlock: typed loosely, access token, view count, attempts reset.
  rows[0].failedAttempts = 2;
  const opened = await svc.unlock(made.token, made.password.toLowerCase().replace(/-/g, ' '));
  assert.deepEqual(Object.keys(opened).sort(), ['access', 'allow_pdf', 'expires_at', 'slide_count', 'title']);
  assert.equal(rows[0].viewCount, 1);
  assert.equal(rows[0].failedAttempts, 0);
  assert.ok(rows[0].lastViewedAt);
  const auth = `Bearer ${opened.access}`;
  const slides = await svc.slides(await svc.requireAccess(made.token, auth));
  assert.deepEqual(slides, [{ n: 1, w: 1440, h: 900, caption: 'Home' }]);
  assert.equal((await status(svc.requireAccess(made.token, undefined))).status, 401);

  // PDF only when the link allows it.
  assert.deepEqual(await status(svc.pdfStream(rows[0])), { status: 404, message: NOT_AVAILABLE });
  const pdfLink = await svc.create('u', 'o', 'p', PRES, { allow_pdf: true });
  assert.equal((await status(svc.pdfStream(rows[1]))).status, 200);
  // Access for one link does not open another.
  assert.equal((await status(svc.requireAccess(pdfLink.token, auth))).status, 404);

  // Lockout: five wrong tries lock for 15 minutes, even against the right password.
  for (let i = 1; i <= 5; i++) {
    assert.deepEqual(await status(svc.unlock(made.token, 'WRONG-WRONG')), { status: 401, message: WRONG_PASSWORD });
  }
  assert.equal(rows[0].lockedUntil?.getTime(), clock.getTime() + 15 * 60 * 1000);
  assert.deepEqual(await status(svc.unlock(made.token, made.password)), { status: 429, message: LOCKED });
  assert.equal((await svc.list('u', 'o', 'p', PRES)).find((l) => l.id === rows[0].id)?.state, 'locked');
  clock = new Date(clock.getTime() + 15 * 60 * 1000 + 1);
  assert.equal((await status(svc.unlock(made.token, made.password))).status, 200);

  // Never built → not available.
  built = false;
  assert.equal((await status(svc.unlock(made.token, made.password))).message, NOT_AVAILABLE);
  built = true;

  // Unknown, expired and revoked answer identically.
  const unknown = await status(svc.unlock('A'.repeat(43), 'x'));
  const malformed = await status(svc.unlock('nope', 'x'));
  const short = await svc.create('u', 'o', 'p', PRES, { expires_in_days: 1 });
  clock = new Date(clock.getTime() + 864e5);
  const expired = await status(svc.unlock(short.token, short.password));
  await svc.revoke('u', 'o', 'p', PRES, rows[0].id);
  const revoked = await status(svc.unlock(made.token, made.password));
  for (const r of [unknown, malformed, expired, revoked]) assert.deepEqual(r, { status: 404, message: NOT_AVAILABLE });

  // A valid access token stops working as soon as its link is revoked.
  assert.deepEqual(await status(svc.requireAccess(made.token, auth)), { status: 404, message: NOT_AVAILABLE });
  assert.equal((await svc.list('u', 'o', 'p', PRES)).find((l) => l.id === rows[0].id)?.state, 'revoked');

  // The member JWT strategy refuses a presentation viewer token.
  const strategy = new JwtStrategy(config, { findById: async () => ({ id: 'u', username: 'x' }) } as unknown as UsersService);
  await assert.rejects(strategy.validate({ typ: 'presentation', link: rows[0].id } as never), (e: unknown) =>
    e instanceof HttpException && e.getStatus() === 401,
  );
  assert.deepEqual(await strategy.validate({ sub: 'u', username: 'x' }), { id: 'u', username: 'x' });
  console.log('design-presentation-links checks passed');
}

if (require.main === module) {
  run().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
