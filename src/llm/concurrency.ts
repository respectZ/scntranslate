/**
 * Promise-based counting semaphore for concurrency control.
 *
 * Waiters are queued in FIFO order — the first caller to request a lock
 * is the first to receive it when a slot becomes available.
 */
export class Semaphore {
  private current = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly count: number) {
    if (count < 1) throw new RangeError("Semaphore count must be >= 1");
  }

  /** Wait until a slot is available, then acquire it. */
  async acquire(): Promise<void> {
    if (this.current < this.count) {
      this.current++;
      return;
    }
    return new Promise<void>((resolve) => {
      this.queue.push(resolve);
    });
  }

  /** Release a previously acquired slot, waking the next waiter if any. */
  release(): void {
    const next = this.queue.shift();
    if (next) {
      // Hand the slot directly to the next waiter — don't bounce
      // through the counter; the waiter already counts as "in-flight".
      next();
    } else {
      this.current--;
    }
  }

  /**
   * Acquire a slot, execute `fn`, and release the slot in a `finally` block.
   * Returns the result of `fn`.
   */
  async withLock<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }
}
