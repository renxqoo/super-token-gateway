type Admission<O> = {
  signal?: AbortSignal;
  deadline?: number | undefined;
  capacity?: number;
  onDrop: () => O;
};

export class MicroBatchQueue<I, O> {
  private pending: {
    input: I;
    start?: () => boolean;
    resolve: (value: O | PromiseLike<O>) => void;
    reject: (err: unknown) => void;
  }[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private microtaskScheduled = false;
  private lastArrivalAt = -Infinity;
  private inflight = 0;
  private drainWaiters: (() => void)[] = [];

  constructor(
    private readonly executeBatch: (items: I[]) => Promise<(O | PromiseLike<O>)[]>,
    private readonly maxBatch: number,
    private readonly waitMs: number,
    private readonly maxConcurrency: number,
    private readonly mode: "immediate" | "collect-bursts" | "adaptive" = "immediate",
    private readonly coalesceThreshold?: number,
  ) {}

  enqueue(input: I, admission?: Admission<O>): Promise<O> {
    let burst = false;
    if (this.mode === "collect-bursts" && this.waitMs > 0) {
      const now = performance.now();
      burst = now - this.lastArrivalAt <= this.waitMs;
      this.lastArrivalAt = now;
    }
    return new Promise<O>((resolve, reject) => {
      const item: (typeof this.pending)[number] = { input, resolve, reject };
      if (admission) {
        const { signal, deadline, capacity } = admission;
        const expired = () =>
          signal?.aborted || (deadline !== undefined && performance.now() >= deadline);
        const fail = () => {
          try {
            resolve(admission.onDrop());
          } catch (error) {
            reject(error);
          }
        };
        if (expired() || (capacity !== undefined && this.pending.length >= capacity)) {
          fail();
          return;
        }
        let timeout: ReturnType<typeof setTimeout> | undefined;
        const cleanup = () => {
          signal?.removeEventListener("abort", drop);
          if (timeout !== undefined) clearTimeout(timeout);
        };
        const drop = () => {
          const index = this.pending.indexOf(item);
          if (index < 0) return;
          this.pending.splice(index, 1);
          cleanup();
          fail();
          if (!this.pending.length && this.timer) {
            clearTimeout(this.timer);
            this.timer = undefined;
          }
          this.checkDrained();
        };
        signal?.addEventListener("abort", drop, { once: true });
        if (deadline !== undefined)
          timeout = setTimeout(drop, Math.max(1, Math.ceil(deadline - performance.now())));
        item.start = () => {
          cleanup();
          if (!expired()) return true;
          fail();
          return false;
        };
      }
      this.pending.push(item);
      if (this.pending.length >= this.maxBatch) {
        if (this.timer) {
          clearTimeout(this.timer);
          this.timer = undefined;
        }
        this.pump();
      } else if (this.inflight === 0 && !burst && !this.timer) {
        if (!this.microtaskScheduled) {
          this.microtaskScheduled = true;
          queueMicrotask(() => {
            this.microtaskScheduled = false;
            const canFlush =
              this.mode === "adaptive" ? this.inflight === 0 : this.inflight < this.maxConcurrency;
            if (this.pending.length > 0 && canFlush && !(this.mode === "adaptive" && this.timer)) {
              if (this.timer) {
                clearTimeout(this.timer);
                this.timer = undefined;
              }
              this.pump();
            }
          });
        }
      } else if (this.mode !== "adaptive" && !this.timer && this.inflight < this.maxConcurrency) {
        if (this.waitMs <= 0) {
          this.pump();
        } else {
          this.timer = setTimeout(() => {
            this.timer = undefined;
            this.pump();
          }, this.waitMs);
        }
      }
    });
  }

  private checkDrained(): void {
    if (this.pending.length === 0 && this.inflight === 0 && this.drainWaiters.length > 0) {
      const waiters = this.drainWaiters.splice(0, this.drainWaiters.length);
      for (const resolve of waiters) resolve();
    }
  }

  private finishBatch(): void {
    this.inflight--;
    if (this.pending.length === 0) {
      this.checkDrained();
      return;
    }
    if (
      this.mode === "adaptive" &&
      this.coalesceThreshold !== undefined &&
      this.waitMs > 0 &&
      this.drainWaiters.length === 0 &&
      this.pending.length >= this.coalesceThreshold &&
      this.pending.length < this.maxBatch
    ) {
      if (!this.timer) {
        this.timer = setTimeout(() => {
          this.timer = undefined;
          this.pump();
        }, this.waitMs);
      }
      return;
    }
    if (this.mode === "immediate" || this.mode === "adaptive" || !this.timer) {
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = undefined;
      }
      this.pump();
    }
  }

  private pump(): void {
    while (this.pending.length > 0 && this.inflight < this.maxConcurrency) {
      let slice: typeof this.pending;
      if (this.pending.length <= this.maxBatch) {
        slice = this.pending;
        this.pending = [];
      } else {
        slice = this.pending.splice(0, this.maxBatch);
      }
      let len = 0;
      for (const item of slice) if (!item.start || item.start()) slice[len++] = item;
      if (!len) {
        this.checkDrained();
        continue;
      }
      const inputs = Array.from<I>({ length: len });
      for (let i = 0; i < len; i++) inputs[i] = slice[i]!.input;
      this.inflight++;
      void this.executeBatch(inputs).then(
        (results) => {
          for (let i = 0; i < len; i++) slice[i]!.resolve(results[i]!);
          this.finishBatch();
        },
        (error) => {
          for (let i = 0; i < len; i++) slice[i]!.reject(error);
          this.finishBatch();
        },
      );
    }
  }

  async drain(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.pump();
    if (this.pending.length === 0 && this.inflight === 0) return;
    await new Promise<void>((resolve) => {
      this.drainWaiters.push(resolve);
    });
  }
}
