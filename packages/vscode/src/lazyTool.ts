/** Preload and first use share one initialization. A failed load can be retried. */
export class LazyTool<T> {
  private pending?: Promise<T>;

  constructor(private readonly initialize: () => T | Promise<T>) {}

  load(): Promise<T> {
    if (!this.pending) {
      const attempt = Promise.resolve().then(this.initialize);
      this.pending = attempt;
      void attempt.catch(() => {
        if (this.pending === attempt) this.pending = undefined;
      });
    }
    return this.pending;
  }
}
