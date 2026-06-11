/**
 * Auto-lock controller (PLAN.md §3.5 / Step 10).
 *
 * The app locks after a period of inactivity (default 60s). Foreground user activity calls
 * touch() to refresh the timer; unlock() opens the app after a successful PIN/biometric
 * check (the biometric prompt itself is native). This holds only lock STATE — it never
 * touches keys or data.
 */
import {AUTO_LOCK_MS} from '../config';

export type LockState = 'locked' | 'unlocked';

export class AutoLock {
  private state: LockState = 'locked';
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<(state: LockState) => void>();

  constructor(private readonly timeoutMs: number = AUTO_LOCK_MS) {}

  getState(): LockState {
    return this.state;
  }

  onChange(listener: (state: LockState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Open the app (after a successful unlock) and arm the inactivity timer. */
  unlock(): void {
    this.setState('unlocked');
    this.arm();
  }

  /** Lock immediately (timeout, backgrounding, or manual). */
  lock(): void {
    this.disarm();
    this.setState('locked');
  }

  /** Register user activity; refreshes the inactivity timer while unlocked. */
  touch(): void {
    if (this.state === 'unlocked') {
      this.arm();
    }
  }

  /** Stop any pending timer (e.g. on teardown). */
  dispose(): void {
    this.disarm();
  }

  private arm(): void {
    this.disarm();
    this.timer = setTimeout(() => this.lock(), this.timeoutMs);
  }

  private disarm(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private setState(next: LockState): void {
    if (next === this.state) {
      return;
    }
    this.state = next;
    for (const listener of this.listeners) {
      listener(next);
    }
  }
}
