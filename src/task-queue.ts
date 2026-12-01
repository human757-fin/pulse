export class TaskQueue {
  private active = 0;
  private waiting: (() => void)[] = [];
  constructor(private concurrency: number) {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new Error('Invalid queue concurrency.');
  }
  run<T>(task: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const start = () => {
        this.active++;
        void Promise.resolve().then(task).then(resolve, reject).finally(() => {
          this.active--;
          this.waiting.shift()?.();
        });
      };
      if (this.active < this.concurrency) start();
      else this.waiting.push(start);
    });
  }
}
