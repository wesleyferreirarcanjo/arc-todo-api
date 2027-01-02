/**
 * Computer chats (#arc-1425): the owner's requests and the live stream of one PC. The PC
 * keeps the conversation; the API passes it on and writes none of it to a table, a cache or
 * a log. Log lines here carry ids and status codes only.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import type { Response } from 'express';
import { Repository } from 'typeorm';
import { windowsSurfaceAccess } from '../devices/device.util';
import { AppErrorKey, appError } from '../errors/app-errors';
import { SSE_HEARTBEAT_MS } from '../qa-queue/qa-queue-sse.util';
import { ChatEvent, ChatPage, ChatResume } from './chats.resume';
import { Machine } from './machine.entity';

/** Refusal code of the PC → app error. */
const REFUSALS: Record<string, AppErrorKey> = {
  chats_off: 'CHATS_OFF',
  chat_not_found: 'CHAT_NOT_FOUND',
  paused: 'CHAT_REFUSED_PAUSED',
  too_old: 'CHAT_REFUSED_TOO_OLD',
  bad_request: 'CHAT_REFUSED_BAD_REQUEST',
  text_too_long: 'CHAT_REFUSED_TEXT_TOO_LONG',
  project_not_allowed: 'CHAT_REFUSED_PROJECT_NOT_ALLOWED',
  folder_missing: 'CHAT_REFUSED_FOLDER_MISSING',
  ai_missing: 'CHAT_REFUSED_AI_MISSING',
  chat_busy: 'CHAT_REFUSED_CHAT_BUSY',
  read_only: 'CHAT_REFUSED_READ_ONLY',
  no_stop_key: 'CHAT_REFUSED_NO_STOP_KEY',
  not_saved: 'CHAT_REFUSED_NOT_SAVED',
  question_over: 'CHAT_REFUSED_QUESTION_OVER',
  mode_not_changed: 'CHAT_REFUSED_MODE_NOT_CHANGED',
  chat_closed: 'CHAT_REFUSED_CHAT_CLOSED',
  not_taken: 'CHAT_REFUSED_NOT_TAKEN',
};

type RelayAnswer = {
  delivered?: boolean;
  reason?: string;
  answered?: boolean;
  ok?: boolean;
  payload?: unknown;
};

type RelayLine = {
  type?: string;
  online?: boolean;
  chats?: boolean | null;
  chatId?: string;
  event?: ChatEvent;
  chat?: unknown;
};

const MAX_LINE_CHARS = 4 * 1024 * 1024;
/** More than this waiting for a browser that does not read ends its stream. */
const MAX_UNREAD_BYTES = 8 * 1024 * 1024;

/** Whole lines of a byte stream, also when a line or a character arrives in pieces. */
export async function* ndjsonLines(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const chunk of chunks) {
    const parts = (rest + decoder.decode(chunk, { stream: true })).split('\n');
    rest = parts.pop() ?? '';
    if (rest.length > MAX_LINE_CHARS) throw new Error('chat line too long');
    for (const line of parts) yield line;
  }
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
    if (signal.aborted) done();
  });

@Injectable()
export class ChatsService {
  private readonly logger = new Logger(ChatsService.name);

  /** Replaced by the check. */
  readonly timing = {
    /** Above the 20 s the relay waits for the PC. */
    callMs: 25_000,
    heartbeatMs: SSE_HEARTBEAT_MS,
    recheckMs: 15_000,
    /** The relay writes at least every 15 s. */
    silentMs: 45_000,
    backoffMs: 1_000,
    maxBackoffMs: 10_000,
    retryReadMs: 5_000,
  };

  constructor(
    private readonly config: ConfigService,
    @InjectRepository(Machine)
    private readonly machines: Repository<Machine>,
  ) {}

  /** Owner only: a stranger and an administrator get the same not-found (BR-ACL-20). */
  private async ownedMachine(id: string, userId: string): Promise<Machine> {
    const machine = await this.machines.findOne({ where: { id } });
    if (windowsSurfaceAccess(machine, userId) === 'missing') throw appError('CONTROL_NOT_FOUND');
    if (machine!.revokedAt) throw appError('CONTROL_REVOKED');
    return machine!;
  }

  /** One request to the PC, checked again every time. Never repeated from here. */
  async ask(machineId: string, userId: string, request: Record<string, unknown>): Promise<unknown> {
    const machine = await this.ownedMachine(machineId, userId);
    return this.call(machine.id, userId, request);
  }

  private relay(): { base: string; token: string } | null {
    const base = this.config.get<string>('ARC_CONTROL_URL')?.replace(/\/$/, '');
    const token = this.config.get<string>('ARC_CONTROL_INTERNAL_TOKEN');
    return base && token ? { base, token } : null;
  }

  private async call(machineId: string, userId: string, request: Record<string, unknown>): Promise<unknown> {
    const relay = this.relay();
    if (!relay) throw appError('CHAT_PC_OFFLINE');
    let answer: RelayAnswer;
    try {
      const response = await fetch(`${relay.base}/internal/machines/chat`, {
        method: 'POST',
        signal: AbortSignal.timeout(this.timing.callMs),
        headers: { Authorization: `Bearer ${relay.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ machineId, userId, request }),
      });
      if (!response.ok) {
        this.logger.warn(`arc-control chat answered ${response.status} for machine ${machineId}`);
        throw appError('CHAT_PC_OFFLINE');
      }
      answer = (await response.json()) as RelayAnswer;
    } catch (error) {
      // The error itself is dropped: a parse error quotes what it read.
      const name = (error as Error).name;
      if (name === 'TimeoutError') throw appError('CHAT_NO_ANSWER');
      throw appError('CHAT_PC_OFFLINE');
    }
    if (!answer.delivered) {
      throw appError(answer.reason === 'unsupported' ? 'CHAT_PC_OUTDATED' : 'CHAT_PC_OFFLINE');
    }
    if (!answer.answered) throw appError('CHAT_NO_ANSWER');
    if (!answer.ok) {
      const code = String((answer.payload as { code?: unknown } | null)?.code);
      throw appError(Object.prototype.hasOwnProperty.call(REFUSALS, code) ? REFUSALS[code] : 'CHAT_REFUSED_BAD_REQUEST');
    }
    return answer.payload;
  }

  /**
   * The live stream of one PC as server-sent events. Written by hand: only `event` may carry
   * an `id:`, and Nest's `@Sse` numbers every message.
   */
  async stream(
    machineId: string,
    userId: string,
    chatId: string | undefined,
    after: number,
    response: Response,
  ): Promise<void> {
    const machine = await this.ownedMachine(machineId, userId);
    if (response.destroyed) return;

    const gone = new AbortController();
    const end = () => {
      if (gone.signal.aborted) return;
      gone.abort();
      clearInterval(heartbeat);
      clearInterval(recheck);
      resume?.close();
      response.end();
    };
    const write = (text: string): boolean => {
      if (gone.signal.aborted) return true;
      if (response.writableLength > MAX_UNREAD_BYTES) {
        end();
        return true;
      }
      return response.write(text);
    };
    const send = (type: string, data: unknown) => write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    /** Waits when the browser is slow, so a long history is not piled up here. */
    const drained = () =>
      new Promise<void>((resolve) => {
        const done = () => {
          response.off('drain', done);
          gone.signal.removeEventListener('abort', done);
          resolve();
        };
        response.on('drain', done);
        gone.signal.addEventListener('abort', done);
        if (gone.signal.aborted) done();
      });

    const resume = chatId
      ? new ChatResume({
          after,
          retryMs: this.timing.retryReadMs,
          readPage: async (from) => {
            try {
              return (await this.call(machine.id, userId, { op: 'events', chatId, after: from })) as ChatPage;
            } catch (error) {
              // Not there yet: its first events come live.
              if ((error as { appCode?: string }).appCode === appError('CHAT_NOT_FOUND').appCode) {
                return { events: [], more: false, lastSeq: from };
              }
              throw error;
            }
          },
          emit: async (event) => {
            if (!write(`event: event\nid: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`)) await drained();
          },
        })
      : null;

    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      Connection: 'keep-alive',
      'Cache-Control': 'private, no-cache, no-store, must-revalidate, max-age=0, no-transform',
      'X-Accel-Buffering': 'no',
    });
    response.flushHeaders();
    const heartbeat = setInterval(() => write('event: heartbeat\n\n'), this.timing.heartbeatMs);
    const recheck = setInterval(() => {
      // Revoked, another owner, or no way to tell: the stream ends.
      this.ownedMachine(machine.id, userId).catch(end);
    }, this.timing.recheckMs);
    response.on('close', end);

    let told = '';
    const tellPc = (online: boolean, chats: boolean | null, always: boolean) => {
      const next = `${online}:${chats}`;
      if (!always && next === told) return;
      told = next;
      send('pc', { online, chats });
    };
    const onLine = (line: RelayLine) => {
      if (line.type === 'pc') {
        // Said on every change, also when another socket took over: read again then.
        tellPc(line.online === true, line.chats ?? null, true);
        if (line.online && line.chats === true) resume?.catchUp();
        else resume?.pause();
      } else if (line.type === 'event' && line.chatId === chatId && line.event) {
        resume?.live(line.event);
      } else if (line.type === 'chat') {
        send('chat', line.chat);
      } else if (line.type === 'lagged') {
        resume?.catchUp();
      }
    };

    const query = new URLSearchParams({ machineId: machine.id, userId });
    let backoff = this.timing.backoffMs;
    while (!gone.signal.aborted) {
      const relay = this.relay();
      const silent = new AbortController();
      let watchdog: NodeJS.Timeout | undefined;
      const alive = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => silent.abort(), this.timing.silentMs);
      };
      try {
        if (relay) {
          alive();
          const upstream = await fetch(`${relay.base}/internal/machines/chat-events?${query}`, {
            headers: { Authorization: `Bearer ${relay.token}` },
            signal: AbortSignal.any([gone.signal, silent.signal]),
          });
          if (upstream.ok && upstream.body) {
            for await (const text of ndjsonLines(upstream.body as unknown as AsyncIterable<Uint8Array>)) {
              alive();
              backoff = this.timing.backoffMs;
              if (text) onLine(JSON.parse(text) as RelayLine);
            }
          } else {
            await upstream.body?.cancel();
            this.logger.warn(`arc-control chat events answered ${upstream.status} for machine ${machine.id}`);
          }
        }
      } catch {
        // Not logged: a parse error would quote the line. The next round tries again.
      } finally {
        clearTimeout(watchdog);
      }
      if (gone.signal.aborted) break;
      resume?.pause();
      tellPc(false, null, false);
      await pause(backoff, gone.signal);
      backoff = Math.min(backoff * 2, this.timing.maxBackoffMs);
    }
  }
}
