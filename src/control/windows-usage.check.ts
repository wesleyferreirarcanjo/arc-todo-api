import { WindowsExecutionOrigin1790902127000 } from '../migrations/1790902127000-WindowsExecutionOrigin';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { WindowsSessionMetrics1790902126000 } from '../migrations/1790902126000-WindowsSessionMetrics';
import { DataSource, DataSourceOptions } from 'typeorm';
import { ControlMachines1790300000000 } from '../migrations/1790300000000-ControlMachines';
import { DeviceKindConsent1790600000000 } from '../migrations/1790600000000-DeviceKindConsent';
import { DeviceIdeSource1790700000000 } from '../migrations/1790700000000-DeviceIdeSource';
import { ControlInternalController } from './control-internal.controller';
import { ControlService } from './control.service';
import { ControlSession } from './control-session.entity';
import { Machine } from './machine.entity';
import { TokenUsage } from './token-usage.entity';

const { withCluster } = require('../../scripts/pg-cluster');

withCluster(async (options: DataSourceOptions) => {
  const db = await new DataSource({
    ...options, entities: [Machine, ControlSession, TokenUsage],
  }).initialize();
  const runner = db.createQueryRunner();
  try {
    await db.query('CREATE TABLE users(id uuid PRIMARY KEY)');
    await new ControlMachines1790300000000().up(runner);
    await new DeviceKindConsent1790600000000().up(runner);
    await new DeviceIdeSource1790700000000().up(runner);
    const migration = new WindowsSessionMetrics1790902126000();
    await migration.up(runner);
    const origin = new WindowsExecutionOrigin1790902127000();
    await origin.up(runner);
    const machines = db.getRepository(Machine);
    const sessions = db.getRepository(ControlSession);
    const usage = db.getRepository(TokenUsage);
    const service = new ControlService(
      null!, null!, null!, machines, null!, sessions, null!, usage, db,
    );
    const controller = new ControlInternalController(service);
    const owner = randomUUID();
    const other = randomUUID();
    await db.query('INSERT INTO users VALUES ($1), ($2)', [owner, other]);
    const machineId = randomUUID();
    await machines.insert({ id: machineId, ownerUserId: owner, name: 'synthetic', tokenHash: randomUUID() });
    const sessionId = randomUUID();
    await sessions.insert({ id: sessionId, machineId, callerUserId: owner, lastActivityAt: new Date(), closedAt: new Date() });
    const remote = {
      machineId, arcTodoUserId: owner, source: 'arc-windows',
      turnId: randomUUID(), controlSessionId: sessionId, runId: randomUUID(),
      workerId: 'gpt-6-luna-1', role: 'worker', provider: 'codex', model: 'gpt-6-luna',
      effort: 'low', category: 'mixed', durationMs: 320, complete: false,
      reportedInputTokens: 9, estimatedOutputTokens: 3, costDelta: 0.00000017,
      costCurrency: 'USD', costProvenance: 'reported',
    };
    const post = (dto: Record<string, unknown>) => controller.recordUsage(dto);
    // Optional cross-repo check: run relay's usage_wire_contract with
    // ARC_USAGE_FIXTURE set, then pass its JSON file as the first argument.
    if (process.argv[2]) {
      const frames = JSON.parse(readFileSync(process.argv[2],'utf8'));
      assert.equal(frames.length,4);
      const { machineId: pc, arcTodoUserId: user, controlSessionId: remoteId } = frames[2];
      await db.query('INSERT INTO users VALUES ($1)',[user]);
      await machines.insert({ id: pc, ownerUserId: user, name: 'wire', tokenHash: randomUUID() });
      await sessions.insert({ id: remoteId, machineId: pc, callerUserId: user, lastActivityAt: new Date(), closedAt: new Date() });
      for (const frame of frames) {
        for (const inserted of [true,false]) {
          assert.deepEqual(await post(frame),{ inserted, turnId: frame.turnId });
        }
      }
      const saved = await usage.findBy({ machineId: pc });
      assert.equal(saved.length,4);
      for (const frame of frames) {
        assert.equal(saved.find(r => r.turnId === frame.turnId)?.executionOrigin, frame.executionOrigin ?? null);
      }
      assert.equal(saved.reduce((n,r) => n + Number(r.reportedInputTokens),0),6);
      await db.query('DELETE FROM users WHERE id=$1',[user]);
    }
    assert.deepEqual(await post(remote), { inserted: true, turnId: remote.turnId });
    assert.deepEqual(await post(remote), { inserted: false, turnId: remote.turnId });
    const voice = {
      ...remote, turnId: randomUUID(), sessionId: randomUUID(), controlSessionId: undefined,
      sessionKind: 'voice', recordKind: 'turn', retryCount: 1, outcome: 'completed',
      occurredAt: new Date().toISOString(), stageTimingsMs: { recognition: 12, playback: 50 },
      estimatedCostUsd: 0.00000013, pricingVersion: 'luna-2026-12-28',
    };
    const race = await Promise.all([post(voice),post(voice)]);
    assert.equal(race.filter(r => r.inserted).length, 1);
    for (const session of [voice, { ...voice, controlSessionId: sessionId, sessionKind: 'remote', sessionId }]) {
      const summary = {
        ...session, turnId: randomUUID(), recordKind: 'summary', attemptCount: 1,
        actionCount: 0, errorCount: 0, reportedInputTokens: null, estimatedOutputTokens: null,
        estimatedCostUsd: null, pricingVersion: null, costDelta: null, costCurrency: null, costProvenance: null,
      };
      assert.equal((await post(summary)).inserted, true);
      assert.equal((await post(summary)).inserted, false);
      await assert.rejects(post({ ...summary, turnId: randomUUID() }), { status: 409 });
      await assert.rejects(post({ ...summary, costDelta: 2 }), { status: 400 });
    }
    for (const change of [
      { prompt: 'PRIVATE_CANARY' }, { stageTimingsMs: { PRIVATE_CANARY: 1 } },
      { durationMs: -1 }, { costDelta: Infinity }, { occurredAt: '2026-02-30T01:00:00.000Z' },
      { controlSessionId: sessionId }, { model: 'PRIVATE_CANARY' }, { reportedInputTokens: 3e9 },
    ]) await assert.rejects(post({ ...voice, ...change }), { status: 400 });
    await assert.rejects(post({ ...voice, durationMs: 99 }), { status: 409 });
    await assert.rejects(post({ ...voice, arcTodoUserId: other }), { status: 404 });
    await assert.rejects(post({ ...remote, controlSessionId: randomUUID() }), { status: 404 });
    assert.equal((await service.listUsage(machineId,owner)).length,2);
    const rows = await usage.find();
    assert.equal(rows.length,4);
    assert.equal(rows.reduce((sum,r) => sum + Number(r.reportedInputTokens),0),18);
    assert.equal(rows.find(r => r.turnId === remote.turnId)?.estimatedCostUsd,null);
    assert(!JSON.stringify(rows).includes('PRIVATE_CANARY'));
    const observed = { ...voice, turnId: randomUUID(), sessionId: randomUUID(), workerId: randomUUID(),
      executionOrigin: 'acp', counterBasis: 'cumulative', reportedOutputTokens: 1,
      cachedInputTokens: 4, estimatedOutputTokens: null, complete: true };
    const terminal = { ...observed, workerId: randomUUID(), parentWorkerId: observed.workerId,
      turnId: randomUUID(), executionOrigin: 'terminal', counterBasis: 'turn', outcome: 'cancelled',
      reportedInputTokens: null, reportedOutputTokens: null, cachedInputTokens: null, complete: false,
      costCurrency: null, costProvenance: null, costDelta: null, pricingVersion: null, estimatedCostUsd: null };
    for (const dto of [observed, { ...observed, turnId: randomUUID() }, terminal]) {
      assert.equal((await post(dto)).inserted, true);
      assert.equal((await post(dto)).inserted, false);
    }
    await assert.rejects(post({ ...terminal, executionOrigin: 'shell' }), { status: 400 });
    await assert.rejects(post({ ...terminal, executionOrigin: 'acp' }), { status: 409 });
    await assert.rejects(service.listUsage(machineId, other), { status: 404 });
    const list = await service.listUsage(machineId, owner);
    assert.equal(list.length, 5);
    assert.equal(list.find(r => r.turnId === remote.turnId)?.executionOrigin, null);
    const sample = list.filter(r => r.sessionId === observed.sessionId);
    assert.equal(sample.length, 3);
    assert.equal(sample.filter(r => r.executionOrigin === 'acp').length, 2);
    const cli = sample.find(r => r.executionOrigin === 'terminal')!;
    assert.equal(cli.parentWorkerId, observed.workerId);
    assert.equal(cli.costDelta, null);
    assert.equal(cli.complete, false);
    assert.equal(cli.outcome, 'cancelled');
    assert.deepEqual(cli.sessionTotals, { turns: 3, inputTokens: 18, outputTokens: 2,
      reportedUsd: 0.00000034, estimatedUsd: null, incomplete: true });
    assert.equal(cli.groupTotals.inputTokens, null);
    assert.equal(cli.groupTotals.turns, 1);
    assert.equal(sample.find(r => r.turnId === observed.turnId)?.groupTotals.turns, 2);
    const estimate = { ...observed, sessionId: randomUUID(), turnId: randomUUID(),
      complete: false, costDelta: 0.05, costProvenance: 'estimated' };
    await post(estimate);
    const priced = (await service.listUsage(machineId, owner)).find(r => r.turnId === estimate.turnId)!;
    assert.equal(priced.sessionTotals.reportedUsd, null);
    assert.equal(priced.sessionTotals.estimatedUsd, 0.05);
    assert.equal(priced.sessionTotals.incomplete, true);
    await machines.update(machineId,{ revokedAt: new Date() });
    await assert.rejects(post(voice), { status: 404 });
    const ide = { arcTodoUserId: owner, turnId: randomUUID(), source: 'arc-ide' };
    assert.deepEqual(await service.reportUsage(owner,ide),{ inserted: true });
    assert.deepEqual(await service.reportUsage(owner,ide),{ inserted: false });
    assert.throws(() => service.reportUsage(owner,remote), { status: 400 });
    await origin.down(runner);
    assert.equal(await runner.hasColumn('token_usage','execution_origin'),false);
    await migration.down(runner);
    assert.equal(await runner.hasColumn('token_usage','session_id'),false);
    assert.equal((await db.query('SELECT * FROM token_usage WHERE source = $1',['arc-ide'])).length,1);
  } finally {
    await runner.release();
    await db.destroy();
  }
}).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
