/**
 * A clock the test drives by hand, so a schedule can be exercised without
 * waiting for it.
 */
export class FakeClock {
  private current = 0;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();
  private nextId = 1;

  /**
   * The delays the clock was asked to wait for, in the order they were asked for.
   */
  readonly delays: number[] = [];

  now = (): number => this.current;

  schedule = (callback: () => void, delayMs: number): (() => void) => {
    this.delays.push(delayMs);
    const id = this.nextId++;
    this.timers.set(id, { at: this.current + delayMs, callback });
    return () => {
      this.timers.delete(id);
    };
  };

  advance(ms: number): void {
    this.current += ms;
    const due = [...this.timers.entries()].filter(([, timer]) => timer.at <= this.current);
    for (const [id, timer] of due) {
      this.timers.delete(id);
      timer.callback();
    }
  }
}
