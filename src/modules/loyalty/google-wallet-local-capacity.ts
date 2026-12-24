// Process-local bulkhead only. PostgreSQL remains the authority across processes.
// Do not create a second pool or hold a connection while waiting here.
export class WalletGuardUnavailableError extends Error {
  readonly retryAfter = 5;
  constructor() {
    super("Servicio Wallet temporalmente ocupado; intenta más tarde");
  }
}

type Waiter = { key: string; priority: boolean; start: () => void };
export class WalletGuardGate {
  private active = new Set<string>();
  private waiting: Waiter[] = [];
  constructor(
    private readonly concurrency = 2,
    private readonly maxWaiting = 256,
    private readonly waitMs = 2000,
  ) {}

  async run<T>(key: string, work: () => Promise<T>, priority = false): Promise<T> {
    await this.enter(key, priority);
    try {
      return await work();
    } finally {
      this.active.delete(key);
      this.drain();
    }
  }

  private enter(key: string, priority: boolean): Promise<void> {
    if (this.active.size < this.concurrency && !this.active.has(key)) {
      this.active.add(key);
      return Promise.resolve();
    }
    // Reserve a small bounded portion of the wait list for completing already
    // dispatched operations, so floods of admissions cannot crowd out releases.
    if (this.waiting.length >= this.maxWaiting + (priority ? 3 : 0))
      return Promise.reject(new WalletGuardUnavailableError());
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        key,
        priority,
        start: () => {
          clearTimeout(timer);
          resolve();
        },
      };
      const timer = setTimeout(() => {
        this.waiting = this.waiting.filter((w) => w !== waiter);
        reject(new WalletGuardUnavailableError());
        this.drain();
      }, this.waitMs);
      this.waiting.push(waiter);
    });
  }

  private drain() {
    while (this.active.size < this.concurrency) {
      // Prefer finishing an in-flight provider operation. FIFO otherwise;
      // skip blocked keys so an unrelated issuer can use the second slot.
      let index = this.waiting.findIndex((w) => w.priority && !this.active.has(w.key));
      if (index < 0) index = this.waiting.findIndex((w) => !this.active.has(w.key));
      if (index < 0) return;
      const [waiter] = this.waiting.splice(index, 1);
      this.active.add(waiter.key);
      waiter.start();
    }
  }
}

export class WalletWorkerGate {
  private active = 0;
  private issuing = 0;
  constructor(private readonly capacity: number) {}
  enter(source: "issue" | "worker"): (() => void) | null {
    if (this.active >= this.capacity || (source === "issue" && this.issuing >= this.capacity - 1))
      return null;
    this.active++;
    if (source === "issue") this.issuing++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      if (source === "issue") this.issuing--;
    };
  }
}

// Shared with all route bundles in this JS runtime (like the shared pg pool).
const state = globalThis as unknown as {
  walletGuardGate?: WalletGuardGate;
  walletWorkerGate?: WalletWorkerGate;
};
export const walletGuardGate = (state.walletGuardGate ??= new WalletGuardGate());
// Production pg max=5: <=2 guarded worker invocations + <=2 guard transactions.
// Test pool max=15: preserve the three-slot distributed load regression.
export const walletWorkerGate = (state.walletWorkerGate ??= new WalletWorkerGate(
  process.env.NODE_ENV === "production" ? 2 : 3,
));
