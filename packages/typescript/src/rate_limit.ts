/** Serialized async rate limiter shared by HTTP consumers. */

import { performance } from "node:perf_hooks";

/** Minimal limiter contract used by TransitClient. */
export interface RateLimiter {
  wait(): Promise<void>;
  defer(seconds: number): void;
}

export type SleepFunction = (seconds: number) => Promise<void>;

export interface AsyncRateLimiterOptions {
  /** Injectable monotonic clock in seconds (defaults to performance.now()/1000). */
  clock?: () => number;
  /** Injectable sleep in seconds (defaults to setTimeout). */
  sleep?: SleepFunction;
}

const defaultClock = (): number => performance.now() / 1000;

const defaultSleep: SleepFunction = (seconds) =>
  new Promise<void>((resolve) => {
    const delayMs = Math.max(0, seconds) * 1000;
    setTimeout(resolve, delayMs);
  });

/**
 * Enforce a minimum interval between request starts.
 *
 * The promise-chain lock serializes callers so concurrent tasks cannot burst
 * past the budget. `clock` and `sleep` are injectable for deterministic tests.
 * The default interval comes from the registry (16 seconds for data.gov.my).
 */
export class AsyncRateLimiter implements RateLimiter {
  readonly minIntervalSeconds: number;
  private readonly clock: () => number;
  private readonly sleep: SleepFunction;
  private tail: Promise<void> = Promise.resolve();
  private lastRequest: number | null = null;
  private backoffUntil = 0;

  constructor(minIntervalSeconds: number, options: AsyncRateLimiterOptions = {}) {
    if (!Number.isFinite(minIntervalSeconds) || minIntervalSeconds < 0) {
      throw new RangeError("min_interval_seconds cannot be negative");
    }
    this.minIntervalSeconds = minIntervalSeconds;
    this.clock = options.clock ?? defaultClock;
    this.sleep = options.sleep ?? defaultSleep;
  }

  async wait(): Promise<void> {
    let release!: () => void;
    const previous = this.tail;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      const now = this.clock();
      const target = Math.max(
        this.lastRequest !== null ? this.lastRequest + this.minIntervalSeconds : now,
        this.backoffUntil,
      );
      if (target > now) {
        await this.sleep(target - now);
      }
      this.lastRequest = Math.max(this.clock(), target);
    } finally {
      release();
    }
  }

  /** Block future requests until now + seconds after a 429/Retry-After response. */
  defer(seconds: number): void {
    if (seconds > 0) {
      this.backoffUntil = Math.max(this.backoffUntil, this.clock() + seconds);
    }
  }
}
