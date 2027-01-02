/**
 * Keeps one reader's events of one chat in order: strictly rising `seq`, none twice, none
 * missing. Live events are trusted only while they follow each other; anything else is read
 * from the PC again.
 */

export type ChatEvent = { seq: number };

export type ChatPage = { events: ChatEvent[]; more: boolean; lastSeq: number };

export type ChatResumeOptions = {
  /** The number of the last event the reader already has. */
  after: number;
  readPage: (after: number) => Promise<ChatPage>;
  /** May wait for a slow reader. */
  emit: (event: ChatEvent) => void | Promise<void>;
  maxWaiting?: number;
  retryMs?: number;
};

export class ChatResume {
  private last: number;
  private waiting: ChatEvent[] = [];
  /** The PC has something the reader may not have. */
  private stale = false;
  private running = false;
  private retry: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(private readonly options: ChatResumeOptions) {
    this.last = options.after;
  }

  live(event: ChatEvent): void {
    this.waiting.push(event);
    if (this.waiting.length > (this.options.maxWaiting ?? 1000)) {
      // Too far behind to keep them: the PC has them all.
      this.waiting = [];
      this.stale = true;
    }
    // After a failed read, wait for the retry instead of asking once for every event.
    if (!this.retry) void this.pump();
  }

  /** Something may be lost: the stream lagged, broke, or the PC came back. */
  catchUp(): void {
    this.stale = true;
    this.stopRetry();
    void this.pump();
  }

  /** Nobody to read from until the next `catchUp` or live event. */
  pause(): void {
    this.stopRetry();
  }

  close(): void {
    this.closed = true;
    this.waiting = [];
    this.stopRetry();
  }

  private stopRetry(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
  }

  private async send(event: ChatEvent): Promise<void> {
    if (this.closed || event.seq <= this.last) return;
    this.last = event.seq;
    await this.options.emit(event);
  }

  private async read(): Promise<void> {
    for (;;) {
      const before = this.last;
      const page = await this.options.readPage(before);
      for (const event of page.events) await this.send(event);
      // A page that brings nothing new ends it, whatever it says.
      if (this.closed || !page.more || this.last === before) return;
    }
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    /** The number of a live event that a read was already made for. */
    let readFor = 0;
    try {
      while (!this.closed && (this.stale || this.waiting.length)) {
        if (this.stale) {
          this.stale = false;
          await this.read();
          continue;
        }
        const next = this.waiting[0];
        if (next.seq > this.last + 1 && readFor !== next.seq) {
          readFor = next.seq;
          this.stale = true;
          continue;
        }
        // Still a hole after reading: the PC has nothing there to give.
        this.waiting.shift();
        await this.send(next);
      }
    } catch {
      // Not logged: an error here may quote the conversation.
      this.stale = true;
      if (!this.closed) {
        this.retry = setTimeout(() => {
          this.retry = null;
          void this.pump();
        }, this.options.retryMs ?? 5_000);
      }
    } finally {
      this.running = false;
    }
  }
}
