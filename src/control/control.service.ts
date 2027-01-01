import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { DataSource, IsNull, Repository } from 'typeorm';
import { sha256Hex, inspectCode, pkceMatches } from '../auth/desktop-auth.util';
import { DevicesService } from '../devices/devices.service';
import {
  WINDOWS_REMOTE_ENABLED_DEFAULT,
  isWindowsKind,
  windowsListWhere,
  windowsRevokeAccess,
  windowsSurfaceAccess,
} from '../devices/device.util';
import {
  InternalDeviceAuditDto,
  InternalDeviceSessionOpenDto,
} from '../devices/dto/internal-devices.dto';
import {
  APP_ERRORS,
  AppHttpException,
  appError,
} from '../errors/app-errors';
import { UsersService } from '../users/users.service';
import { ControlSession } from './control-session.entity';
import { ControlToolCall } from './control-tool-call.entity';
import { MachineConnectSession } from './machine-connect-session.entity';
import { Machine } from './machine.entity';
import { TokenUsage } from './token-usage.entity';
import {
  CONNECT_CODE_TTL_MS,
  hashMachineToken,
  inspectMachineAuth,
  isUniqueViolation,
  machineConnectCallbackUrl,
  machineStatus,
  mintMachineToken,
} from './machine-token.util';
import { InternalMachineAuthenticateDto } from './dto/internal-machine-authenticate.dto';
import { InternalSessionCloseDto } from './dto/internal-session-close.dto';
import { InternalSessionOpenDto } from './dto/internal-session-open.dto';
import { InternalSessionTouchDto } from './dto/internal-session-touch.dto';
import { InternalToolCallDto } from './dto/internal-tool-call.dto';
import { MachineConnectAuthorizeDto } from './dto/machine-connect-authorize.dto';
import { MachineConnectTokenDto } from './dto/machine-connect-token.dto';
import { UpdateMachineDto } from './dto/update-machine.dto';
import { UsageUploadDto } from './dto/usage-upload.dto';

const TOOL_CALL_LIMIT = 200;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class ControlService {
  private readonly logger = new Logger(ControlService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly usersService: UsersService,
    private readonly devices: DevicesService,
    @InjectRepository(Machine)
    private readonly machines: Repository<Machine>,
    @InjectRepository(MachineConnectSession)
    private readonly connectSessions: Repository<MachineConnectSession>,
    @InjectRepository(ControlSession)
    private readonly sessions: Repository<ControlSession>,
    @InjectRepository(ControlToolCall)
    private readonly toolCalls: Repository<ControlToolCall>,
    @InjectRepository(TokenUsage)
    private readonly usage: Repository<TokenUsage>,
    private readonly dataSource: DataSource,
  ) {}

  // ----- Owner/admin user-facing routes (JWT) -----

  /** Owners see their own Windows rows; admins see all Windows rows for the revoke UI. */
  async listMachines(userId: string) {
    const me = await this.usersService.findById(userId);
    const rows = await this.machines.find({
      where: windowsListWhere(!!me?.isAdmin, userId),
      order: { createdAt: 'DESC' },
    });
    const usernames = new Map<string, string>();
    for (const row of rows) {
      if (!usernames.has(row.ownerUserId)) {
        const owner = await this.usersService.findById(row.ownerUserId);
        usernames.set(row.ownerUserId, owner?.username ?? '');
      }
    }
    return rows.map((row) =>
      this.serializeMachine(row, usernames.get(row.ownerUserId)),
    );
  }

  async updateMachine(id: string, userId: string, dto: UpdateMachineDto) {
    const machine = await this.ownedMachine(id, userId);
    if (dto.name !== undefined) {
      machine.name = dto.name.trim();
    }
    if (dto.remoteEnabled !== undefined) {
      machine.remoteEnabled = dto.remoteEnabled;
    }
    await this.machines.save(machine);
    if (dto.remoteEnabled !== undefined) {
      this.pushRemoteEnabled(machine.id, dto.remoteEnabled);
    }
    return this.serializeMachine(machine);
  }

  /** Owner or admin may revoke — the only admin-allowed mutation. */
  async revokeMachine(id: string, userId: string) {
    const machine = await this.machines.findOne({ where: { id } });
    const me = await this.usersService.findById(userId);
    if (windowsRevokeAccess(machine, userId, !!me?.isAdmin) === 'missing') {
      throw appError('CONTROL_NOT_FOUND');
    }
    return this.devices.revokeInternal({ deviceId: id });
  }

  /** Owner-only detail — admins do not get sessions/tool calls/usage. */
  async listSessions(machineId: string, userId: string) {
    await this.ownedMachine(machineId, userId);
    const rows = await this.sessions.find({
      where: { machineId },
      order: { openedAt: 'DESC' },
      take: TOOL_CALL_LIMIT,
    });
    return rows.map((row) => this.serializeSession(row));
  }

  async listToolCalls(machineId: string, userId: string) {
    await this.ownedMachine(machineId, userId);
    const rows = await this.toolCalls.find({
      where: { machineId },
      order: { createdAt: 'DESC' },
      take: TOOL_CALL_LIMIT,
    });
    return rows.map((row) => this.serializeToolCall(row));
  }

  async listUsage(machineId: string, userId: string) {
    await this.ownedMachine(machineId, userId);
    // Window sums precede the page limit. Cache and reasoning counters are subsets.
    const session = 'u.source, u.session_kind, COALESCE(u.session_id::text, u.control_session_id::text, u.turn_id)';
    const totals = (partition: string) => {
      const over = `OVER (PARTITION BY ${partition})`;
      return `json_build_object(
        'turns', count(*) ${over},
        'inputTokens', sum(u.reported_input_tokens) ${over},
        'outputTokens', sum(u.reported_output_tokens) ${over},
        'reportedUsd', sum(u.cost_delta) FILTER (WHERE u.cost_currency = 'USD' AND u.cost_provenance = 'reported') ${over},
        'estimatedUsd', sum(CASE
          WHEN u.cost_currency = 'USD' AND u.cost_provenance = 'reported' THEN NULL
          WHEN u.cost_currency = 'USD' AND u.cost_provenance = 'estimated' THEN u.cost_delta
          ELSE u.estimated_cost_usd END) ${over},
        'incomplete', bool_or(u.complete IS NOT TRUE OR u.execution_origin IS NULL
          OR u.reported_input_tokens IS NULL OR u.reported_output_tokens IS NULL
          OR u.cost_currency IS DISTINCT FROM 'USD' OR u.cost_provenance IS DISTINCT FROM 'reported') ${over}
      )`;
    };
    const { entities, raw } = await this.usage.createQueryBuilder('u')
      .where('u.machine_id = :machineId AND u.arc_todo_user_id = :userId', { machineId, userId })
      .andWhere("(u.record_kind IS NULL OR u.record_kind = 'turn')")
      .addSelect(totals(session), 'sessionTotals')
      .addSelect(totals(session + ', u.run_id, u.worker_id, u.provider, u.model, u.execution_origin'), 'groupTotals')
      .orderBy('u.created_at', 'DESC').addOrderBy('u.id', 'DESC')
      .take(TOOL_CALL_LIMIT).getRawAndEntities();
    return entities.map((row, i) => ({
      ...this.serializeUsage(row), sessionTotals: raw[i].sessionTotals, groupTotals: raw[i].groupTotals,
    }));
  }

  /** Owner JWT usage upload for Arc IDE (#ard-295) — caller must match. */
  reportUsage(userId: string, dto: UsageUploadDto) {
    if (dto.source.trim().toLowerCase() === 'arc-windows') throw new BadRequestException();
    return this.insertUsage(dto, userId);
  }

  // ----- Connect this machine (PKCE, /auth/machine/*) -----

  authorizeMachineConnect(userId: string, dto: MachineConnectAuthorizeDto) {
    const code = randomBytes(32).toString('base64url');
    const row = this.connectSessions.create({
      userId,
      stateHash: sha256Hex(dto.state),
      codeChallenge: dto.codeChallenge,
      codeHash: sha256Hex(code),
      codeExpiresAt: new Date(Date.now() + CONNECT_CODE_TTL_MS),
      codeUsedAt: null,
      machineName: dto.name?.trim() || null,
      installId: dto.installId ?? null,
      machineId: null,
    });
    return this.connectSessions.save(row).then((saved) => ({
      callbackUrl: machineConnectCallbackUrl(code, dto.state),
      sessionId: saved.id,
    }));
  }

  async connectStatus(sessionId: string, userId: string) {
    if (!UUID_RE.test(sessionId)) {
      throw appError('CONTROL_NOT_FOUND');
    }
    const session = await this.connectSessions.findOne({
      where: { id: sessionId },
    });
    if (!session || session.userId !== userId) {
      throw appError('CONTROL_NOT_FOUND');
    }
    const fallbackName = session.machineName || 'Windows PC';
    if (!session.codeUsedAt || !session.machineId) {
      return {
        status: 'pending' as const,
        machineId: null,
        name: fallbackName,
        online: false,
        remoteEnabled: false,
        relinked: false,
      };
    }
    const machine = await this.machines.findOne({
      where: { id: session.machineId },
    });
    if (!machine) {
      return {
        status: 'connected' as const,
        machineId: session.machineId,
        name: fallbackName,
        online: false,
        remoteEnabled: false,
        relinked: false,
      };
    }
    const relinked =
      machine.createdAt != null &&
      session.createdAt != null &&
      machine.createdAt.getTime() < session.createdAt.getTime();
    return {
      status: 'connected' as const,
      machineId: machine.id,
      name: machine.name,
      online: machineStatus(machine, Date.now()) === 'online',
      remoteEnabled: machine.remoteEnabled,
      relinked,
    };
  }

  async exchangeMachineConnectCode(dto: MachineConnectTokenDto) {
    const presented = sha256Hex(dto.code);
    const found = await this.connectSessions.findOne({
      where: { codeHash: presented },
    });
    const verdict = inspectCode(toCodeCheck(found), presented, Date.now());
    if (verdict !== 'ok' || !found) {
      throw appError(connectCodeError(verdict));
    }
    if (!pkceMatches(dto.codeVerifier, found.codeChallenge)) {
      throw appError('CONTROL_VERIFIER');
    }

    const machineToken = mintMachineToken();
    const result = await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(MachineConnectSession);
      const locked = await repo.findOne({
        where: { id: found.id },
        lock: { mode: 'pessimistic_write' },
      });
      const again = inspectCode(toCodeCheck(locked), presented, Date.now());
      if (again !== 'ok' || !locked) {
        throw appError(connectCodeError(again));
      }
      if (!pkceMatches(dto.codeVerifier, locked.codeChallenge)) {
        throw appError('CONTROL_VERIFIER');
      }
      locked.codeUsedAt = new Date();
      await repo.save(locked);

      const machineRepo = manager.getRepository(Machine);
      const existing = locked.installId
        ? await machineRepo.findOne({
            where: {
              ownerUserId: locked.userId,
              kind: 'windows',
              sourceId: locked.installId,
            },
          })
        : null;

      if (existing) {
        existing.tokenHash = hashMachineToken(machineToken);
        existing.name = locked.machineName || existing.name;
        if (existing.revokedAt != null) {
          existing.revokedAt = null;
          existing.remoteEnabled = WINDOWS_REMOTE_ENABLED_DEFAULT;
        }
        const saved = await machineRepo.save(existing);
        locked.machineId = saved.id;
        await repo.save(locked);
        return { machineId: saved.id, name: saved.name, relinked: true };
      }

      const machine = machineRepo.create({
        ownerUserId: locked.userId,
        kind: 'windows',
        name: locked.machineName || 'Windows PC',
        tokenHash: hashMachineToken(machineToken),
        sourceId: locked.installId ?? null,
        consentMode: 'ask',
        remoteEnabled: WINDOWS_REMOTE_ENABLED_DEFAULT,
        paused: false,
      });
      const saved = await machineRepo.save(machine);
      locked.machineId = saved.id;
      await repo.save(locked);
      return { machineId: saved.id, name: saved.name, relinked: false };
    });

    return {
      machineId: result.machineId,
      machineToken,
      name: result.name,
      relinked: result.relinked,
    };
  }

  // ----- Internal service-token routes (/internal/control/*) -----

  async authenticateMachine(dto: InternalMachineAuthenticateDto) {
    const { machine, verdict } = await this.lookupMachineByToken(
      dto.machineToken,
    );
    if (verdict === 'mismatch' || !machine || !isWindowsKind(machine.kind)) {
      throw appError('CONTROL_TOKEN_INVALID');
    }
    const revoked = verdict === 'revoked';
    if (!revoked) {
      machine.lastSeenAt = new Date();
      await this.machines.save(machine);
    }
    return {
      machineId: machine.id,
      ownerUserId: machine.ownerUserId,
      revoked,
      remoteEnabled: machine.remoteEnabled,
      paused: machine.paused,
    };
  }

  /** The owner of the Windows PC that holds this `Authorization` header. */
  async machineOwner(authorization: string | undefined): Promise<string> {
    const token = /^Bearer (amt_\S+)$/.exec(authorization ?? '')?.[1];
    if (!token) throw appError('CONTROL_TOKEN_INVALID');
    const { machine, verdict } = await this.lookupMachineByToken(token);
    if (verdict !== 'ok' || !machine || !isWindowsKind(machine.kind)) {
      throw appError('CONTROL_TOKEN_INVALID');
    }
    return machine.ownerUserId;
  }

  async setRemoteFromMachine(machineToken: string, on: boolean) {
    const { machine, verdict } = await this.lookupMachineByToken(machineToken);
    if (verdict !== 'ok' || !machine || !isWindowsKind(machine.kind)) {
      throw appError('CONTROL_TOKEN_INVALID');
    }
    machine.remoteEnabled = on;
    await this.machines.save(machine);
    this.pushRemoteEnabled(machine.id, on);
    return {
      machineId: machine.id,
      remoteEnabled: machine.remoteEnabled,
    };
  }

  async openSession(dto: InternalSessionOpenDto) {
    const machine = await this.machines.findOne({
      where: { id: dto.machineId },
    });
    if (!machine || !isWindowsKind(machine.kind)) {
      throw appError('CONTROL_NOT_FOUND');
    }
    try {
      const body = Object.assign(new InternalDeviceSessionOpenDto(), {
        deviceId: dto.machineId,
        callerUserId: dto.callerUserId,
      });
      return await this.devices.openSession(body);
    } catch (error) {
      rethrowWindowsAlias(error);
    }
  }

  async touchSession(dto: InternalSessionTouchDto) {
    try {
      return await this.devices.touchSession(dto);
    } catch (error) {
      rethrowWindowsAlias(error);
    }
  }

  async closeSession(dto: InternalSessionCloseDto) {
    try {
      return await this.devices.closeSession(dto);
    } catch (error) {
      rethrowWindowsAlias(error);
    }
  }

  async recordToolCall(dto: InternalToolCallDto) {
    const machine = await this.machines.findOne({
      where: { id: dto.machineId },
    });
    if (!machine || !isWindowsKind(machine.kind)) {
      throw appError('CONTROL_SESSION_NOT_FOUND');
    }
    try {
      const body = Object.assign(new InternalDeviceAuditDto(), {
        userId: dto.userId,
        deviceId: dto.machineId,
        sessionId: dto.sessionId,
        tool: dto.tool,
        durationMs: dto.durationMs,
        success: dto.success,
        error: dto.error,
        inputsRedacted: dto.inputsRedacted,
      });
      return await this.devices.appendAudit(body);
    } catch (error) {
      rethrowWindowsAlias(error);
    }
  }

  async recordUsageInternal(dto: UsageUploadDto) {
    return { ...await this.insertUsage(dto), turnId: dto.turnId };
  }

  recordWindowsUsage(row: Omit<TokenUsage, 'id' | 'createdAt'>) {
    return this.dataSource.transaction(async manager => {
      const { machineId, arcTodoUserId, controlSessionId, turnId } = row;
      const machine = await manager.findOne(Machine, {
        where: { id: machineId!, ownerUserId: arcTodoUserId, kind: 'windows', revokedAt: IsNull() },
        lock: { mode: 'pessimistic_read' },
      });
      if (!machine) throw appError('CONTROL_NOT_FOUND');
      if (controlSessionId && !await manager.findOne(ControlSession, {
        where: { id: controlSessionId, machineId: machine.id, callerUserId: arcTodoUserId },
        lock: { mode: 'pessimistic_read' },
      })) throw appError('CONTROL_SESSION_NOT_FOUND');

      // ON CONFLICT waits for a competing insert. Read the winner in a fresh
      // statement so only an identical replay is acknowledged.
      const result = await manager.createQueryBuilder().insert().into(TokenUsage)
        .values({ ...row }).orIgnore().returning('id').execute();
      if (result.raw.length) return { inserted: true, turnId };
      const stored = await manager.findOneBy(TokenUsage, { turnId });
      if (!stored || (Object.keys(row) as (keyof typeof row)[]).some(key => {
        if ((key === 'costDelta' || key === 'estimatedCostUsd') &&
            stored[key] != null && row[key] != null) return Number(stored[key]) !== Number(row[key]);
        return !isDeepStrictEqual(stored[key], row[key]);
      })) throw new ConflictException();
      return { inserted: false, turnId };
    });
  }

  // ----- internals -----

  private async lookupMachineByToken(machineToken: string) {
    const presented = hashMachineToken(machineToken);
    const machine = await this.machines.findOne({
      where: { tokenHash: presented },
    });
    const verdict = inspectMachineAuth(
      machine
        ? { tokenHash: machine.tokenHash, revokedAt: machine.revokedAt }
        : null,
      presented,
    );
    return { machine, verdict };
  }

  /** Same row must never be recorded twice — `turn_id` is unique (BR-IDE-58). */
  private async insertUsage(dto: UsageUploadDto, enforcedUserId?: string) {
    if (enforcedUserId && dto.arcTodoUserId !== enforcedUserId) {
      throw appError('CONTROL_USAGE_USER_MISMATCH');
    }
    let machineId: string | null = null;
    if (dto.controlSessionId) {
      const session = await this.sessions.findOne({
        where: { id: dto.controlSessionId },
      });
      machineId = session?.machineId ?? null;
    }
    const existing = await this.usage.findOne({
      where: { turnId: dto.turnId },
    });
    if (existing) {
      return { inserted: false };
    }
    try {
      await this.usage.insert(
        this.usage.create({
          turnId: dto.turnId,
          arcTodoUserId: dto.arcTodoUserId,
          controlSessionId: dto.controlSessionId ?? null,
          machineId,
          estimatedInputTokens: dto.estimatedInputTokens ?? null,
          estimatedOutputTokens: dto.estimatedOutputTokens ?? null,
          reportedInputTokens: dto.reportedInputTokens ?? null,
          reportedOutputTokens: dto.reportedOutputTokens ?? null,
          costDelta: dto.costDelta != null ? String(dto.costDelta) : null,
          costCurrency: dto.costCurrency ?? null,
          source: dto.source,
        }),
      );
      return { inserted: true };
    } catch (error) {
      if (isUniqueViolation(error)) {
        return { inserted: false };
      }
      throw error;
    }
  }

  /**
   * Fire-and-forget push to the arc-control relay so a live agent applies
   * the toggle now. Never fails the PATCH: an offline PC (or a missing
   * relay) reconciles on the agent's next connect (BR-WIN-01).
   */
  private pushRemoteEnabled(machineId: string, on: boolean) {
    const base = this.config.get<string>('ARC_CONTROL_URL')?.replace(/\/$/, '');
    const token = this.config.get<string>('ARC_CONTROL_INTERNAL_TOKEN');
    if (!base || !token) {
      this.logger.warn(
        'ARC_CONTROL_URL/ARC_CONTROL_INTERNAL_TOKEN not set — the PC applies remoteEnabled on its next agent connect',
      );
      return;
    }
    void fetch(`${base}/internal/machines/enable`, {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ machineId, on }),
    })
      .then((response) => {
        if (!response.ok) {
          this.logger.warn(
            `arc-control enable push answered ${response.status} for machine ${machineId}`,
          );
        }
      })
      .catch((error: unknown) => {
        this.logger.warn(
          `arc-control enable push failed for machine ${machineId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
  }

  private async ownedMachine(id: string, userId: string): Promise<Machine> {
    const machine = await this.machines.findOne({ where: { id } });
    // Non-owners (including admins) and non-windows rows see the same
    // not-found as a missing row — no existence leak. BR-ACL-20.
    if (windowsSurfaceAccess(machine, userId) === 'missing') {
      throw appError('CONTROL_NOT_FOUND');
    }
    return machine!;
  }

  private serializeMachine(machine: Machine, ownerUsername?: string) {
    return {
      id: machine.id,
      name: machine.name,
      ownerUserId: machine.ownerUserId,
      ownerUsername: ownerUsername ?? undefined,
      status: machineStatus(machine, Date.now()),
      remoteEnabled: machine.remoteEnabled,
      paused: machine.paused,
      lastSeenAt: machine.lastSeenAt?.toISOString() ?? null,
      revokedAt: machine.revokedAt?.toISOString() ?? null,
    };
  }

  private serializeSession(row: ControlSession) {
    return {
      id: row.id,
      machineId: row.machineId,
      callerUserId: row.callerUserId,
      openedAt: row.openedAt.toISOString(),
      lastActivityAt: row.lastActivityAt.toISOString(),
      closedAt: row.closedAt?.toISOString() ?? null,
      closeReason: row.closeReason,
    };
  }

  private serializeToolCall(row: ControlToolCall) {
    return {
      id: row.id,
      sessionId: row.sessionId,
      tool: row.tool,
      durationMs: row.durationMs,
      success: row.success,
      error: row.error,
      inputsRedacted: row.inputsRedacted,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private serializeUsage(row: TokenUsage) {
    return {
      id: row.id,
      turnId: row.turnId,
      controlSessionId: row.controlSessionId,
      sessionId: row.sessionId,
      sessionKind: row.sessionKind,
      executionOrigin: row.executionOrigin,
      counterBasis: row.counterBasis,
      runId: row.runId,
      workerId: row.workerId,
      parentWorkerId: row.parentWorkerId,
      actionId: row.actionId,
      role: row.role,
      provider: row.provider,
      model: row.model,
      outcome: row.outcome,
      occurredAt: row.occurredAt?.toISOString() ?? null,
      cachedInputTokens: row.cachedInputTokens,
      cacheWriteTokens: row.cacheWriteTokens,
      reasoningOutputTokens: row.reasoningOutputTokens,
      costProvenance: row.costProvenance,
      estimatedCostUsd: row.estimatedCostUsd != null ? Number(row.estimatedCostUsd) : null,
      pricingVersion: row.pricingVersion,
      pricingReason: row.pricingReason,
      complete: row.complete,
      estimatedInputTokens: row.estimatedInputTokens,
      estimatedOutputTokens: row.estimatedOutputTokens,
      reportedInputTokens: row.reportedInputTokens,
      reportedOutputTokens: row.reportedOutputTokens,
      costDelta: row.costDelta != null ? Number(row.costDelta) : null,
      costCurrency: row.costCurrency,
      source: row.source,
      createdAt: row.createdAt.toISOString(),
    };
  }
}

function toCodeCheck(row: MachineConnectSession | null) {
  if (!row) return null;
  return {
    codeHash: row.codeHash,
    codeExpiresAt: row.codeExpiresAt?.getTime() ?? null,
    codeUsedAt: row.codeUsedAt?.getTime() ?? null,
  };
}

function connectCodeError(verdict: string) {
  if (verdict === 'expired') return 'CONTROL_CODE_EXPIRED' as const;
  if (verdict === 'reused') return 'CONTROL_CODE_REUSED' as const;
  return 'CONTROL_CODE_INVALID' as const;
}

/** Keep CONTROL_* codes on the Windows alias; DEVICE_NOT_FOUND is the shared miss. */
function rethrowWindowsAlias(error: unknown): never {
  if (
    error instanceof AppHttpException &&
    error.appCode === APP_ERRORS.DEVICE_NOT_FOUND.code
  ) {
    throw appError('CONTROL_NOT_FOUND');
  }
  throw error;
}
