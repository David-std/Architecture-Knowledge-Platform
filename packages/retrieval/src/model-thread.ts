import { Worker } from "node:worker_threads";

interface Reply<Result> {
  id: number;
  result?: Result;
  error?: string;
}

/**
 * A model in a thread of its own: a run would otherwise hold every other
 * request of the process while it lasts. It starts with the first request.
 */
export class ModelThread<Request extends object, Result> {
  private worker: Worker | undefined;
  private next = 0;
  private readonly waiting = new Map<
    number,
    { resolve: (result: Result) => void; reject: (error: Error) => void }
  >();

  constructor(
    private readonly options: {
      /** What its errors begin with: `PASSAGE_READER` gives `…_TIMEOUT`. */
      name: string;
      file: URL;
      data: Record<string, unknown>;
      timeoutMs: number;
    },
  ) {}

  ask(request: Request): Promise<Result> {
    const id = (this.next += 1);
    const worker = this.start();
    return new Promise<Result>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          this.settle(id)?.reject(new Error(`${this.options.name}_TIMEOUT`)),
        this.options.timeoutMs,
      );
      this.waiting.set(id, {
        resolve: (result) => {
          clearTimeout(timer);
          resolve(result);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      worker.postMessage({ ...request, id });
    });
  }

  async dispose(): Promise<void> {
    const worker = this.worker;
    this.worker = undefined;
    this.failAll(new Error(`${this.options.name}_CLOSED`));
    await worker?.terminate();
  }

  private settle(id: number) {
    const one = this.waiting.get(id);
    this.waiting.delete(id);
    return one;
  }

  private failAll(error: Error): void {
    for (const id of [...this.waiting.keys()]) this.settle(id)?.reject(error);
  }

  private start(): Worker {
    if (this.worker) return this.worker;
    const { name, file, data } = this.options;
    const worker = new Worker(file, { workerData: data });
    // It must not keep the process alive on its own.
    worker.unref();
    worker.on("message", (reply: Reply<Result>) => {
      const one = this.settle(reply.id);
      if (reply.result !== undefined) one?.resolve(reply.result);
      else one?.reject(new Error(reply.error ?? `${name}_FAILED`));
    });
    const lost = (error: Error) => {
      if (this.worker === worker) this.worker = undefined;
      this.failAll(error);
    };
    worker.on("error", lost);
    worker.on("exit", () => lost(new Error(`${name}_STOPPED`)));
    this.worker = worker;
    return worker;
  }
}
