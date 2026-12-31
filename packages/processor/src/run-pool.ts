import type { QuotaSource } from "./agents/shared.js";

export interface RunPoolOptions {
  /** Batches allowed to run at once, across every run that shares the pool. */
  concurrency: number;
  /** Stop starting batches once the runs' combined cost reaches this. */
  maxCostUsd?: number;
}

/**
 * Limits shared by runs that happen side by side, such as one review per
 * focus. Without it, eight focuses would each start their own full set of
 * workers, and an empty credential would have to be discovered eight times.
 */
export class RunPool {
  readonly concurrency: number;
  readonly maxCostUsd?: number;
  quotaExhausted?: { source: QuotaSource; rawMessage: string };
  costLimitReached?: { limitUsd: number; actualUsd: number };
  private costUsd = 0;
  private readonly stopController = new AbortController();
  private readonly running = new Map<string, number>();
  private readonly waiting: { owner: string; start: () => void }[] = [];
  private active = 0;

  constructor(options: RunPoolOptions) {
    // A flag that didn't parse arrives as NaN, which would never start a batch.
    this.concurrency = Math.max(1, Math.floor(options.concurrency) || 1);
    this.maxCostUsd = options.maxCostUsd;
  }

  /** Aborts when a shared limit means no run can continue. */
  get signal(): AbortSignal {
    return this.stopController.signal;
  }

  /** Run `work` when a slot is free. Slots go to the owner using the fewest. */
  async run<T>(owner: string, work: () => Promise<T>): Promise<T> {
    if (this.active >= this.concurrency) {
      await new Promise<void>((start) => this.waiting.push({ owner, start }));
    } else {
      this.claim(owner);
    }
    try {
      return await work();
    } finally {
      this.active--;
      this.running.set(owner, (this.running.get(owner) ?? 1) - 1);
      this.startNext();
    }
  }

  stopForQuota(quota: { source: QuotaSource; rawMessage: string }): void {
    if (this.signal.aborted) return;
    this.quotaExhausted = quota;
    this.stopController.abort(new Error(`Quota exhausted (${quota.source})`));
  }

  addCost(usd: number): void {
    this.costUsd += usd;
    if (this.maxCostUsd === undefined || this.costUsd < this.maxCostUsd || this.signal.aborted) {
      return;
    }
    this.costLimitReached = { limitUsd: this.maxCostUsd, actualUsd: this.costUsd };
    this.stopController.abort(new Error(`Cost limit $${this.maxCostUsd.toFixed(2)} reached`));
  }

  private claim(owner: string): void {
    this.active++;
    this.running.set(owner, (this.running.get(owner) ?? 0) + 1);
  }

  private startNext(): void {
    if (this.waiting.length === 0) return;
    let next = 0;
    for (let i = 1; i < this.waiting.length; i++) {
      if (this.slots(i) < this.slots(next)) next = i;
    }
    const [{ owner, start }] = this.waiting.splice(next, 1);
    this.claim(owner);
    start();
  }

  private slots(index: number): number {
    return this.running.get(this.waiting[index].owner) ?? 0;
  }
}
