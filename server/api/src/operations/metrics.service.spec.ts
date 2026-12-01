import { MetricsService, prometheus } from './metrics.service';

function setup() {
  const values: Record<string, string> = {};
  const transaction = {
    hincrbyfloat: jest.fn((key: string, field: string, value: number) => {
      void key;
      values[field] = String(Number(values[field] ?? 0) + value);
    }),
    exec: jest.fn().mockResolvedValue([[null, '1']]),
  };
  const client = { multi: () => transaction, hgetall: jest.fn(() => Promise.resolve(values)) };
  const queue = (name: string) => ({
    name,
    client: Promise.resolve(client),
    getJobCounts: jest.fn((...types: string[]) =>
      Promise.resolve({
        waiting: types.includes('waiting') ? 2 : 0,
        active: types.includes('active') ? 1 : 0,
        delayed: types.includes('delayed') ? 3 : 0,
        failed: types.includes('failed') ? 4 : 0,
        paused: types.includes('paused') ? 5 : 0,
        prioritized: types.includes('prioritized') ? 7 : 0,
        'waiting-children': types.includes('waiting-children') ? 6 : 0,
      }),
    ),
    isPaused: jest.fn().mockResolvedValue(true),
  });
  const queues = [
    queue('migration-queue'),
    queue('scan-queue'),
    queue('api-monitor-queue'),
  ] as const;
  const service = new MetricsService(...(queues.map((q) => q as never) as [never, never, never]));
  return { service, transaction, values };
}

describe('shared operations metrics', () => {
  it('accumulates cumulative latency buckets and failures across observations', async () => {
    const { service } = setup();
    await service.recordCreation(0.2, true);
    await service.recordCreation(2, false);
    const snapshot = await service.snapshot();
    expect(snapshot.sandbox).toMatchObject({ count: 2, failed: 1, totalSeconds: 2.2 });
    expect(snapshot.sandbox.buckets.map((b) => b.count)).toEqual([0, 1, 1, 1, 2, 2, 2, 2]);
    expect(snapshot.queues[0]).toMatchObject({
      waiting: 9,
      delayed: 3,
      paused: true,
      pausedJobs: 5,
      waitingChildren: 6,
    });
    expect(snapshot.queues.map((queue) => queue.waiting)).toEqual([9, 9, 9]);
    const text = prometheus(snapshot);
    expect(text).toContain('synclab_sandbox_creation_seconds_bucket{le="+Inf"} 2');
    expect(text).toContain('synclab_sandbox_creation_seconds_sum 2.2');
    expect(text).toContain('synclab_queue_jobs{queue="migration-queue",state="waiting"} 9');
    expect(text).toContain('synclab_queue_jobs{queue="migration-queue",state="delayed"} 3');
    expect(text).toContain('synclab_queue_jobs{queue="migration-queue",state="failed"} 4');
    expect(text).toContain('synclab_queue_paused{queue="migration-queue"} 1');
  });

  it('rejects nonnumeric, negative, fractional and excessive sandbox token values', async () => {
    const { service } = setup();
    for (const value of [-1, 1.5, Infinity, '8', 1e12]) {
      await service.recordTokens({ input: value, output: value, injected: 50 });
    }
    await service.recordTokens({ input: 140, output: 20 });
    await service.recordTokens({ input: 10, output: 5 });
    expect((await service.snapshot()).tokens).toEqual({ input: 150, output: 25 });
  });

  it('does not fail a sandbox operation when the client cannot increment hash fields', async () => {
    const queue = { client: Promise.resolve({ multi: () => ({ exec: jest.fn() }) }) };
    const service = new MetricsService(queue as never, queue as never, queue as never);
    await expect(service.recordCreation(1, false)).resolves.toBeUndefined();
    await expect(service.recordTokens({ input: 1, output: 2 })).resolves.toBeUndefined();
  });

  it('does not fail a sandbox operation when Redis rejects a telemetry write', async () => {
    const { service, transaction } = setup();
    transaction.exec.mockRejectedValue(new Error('Redis unavailable'));
    await expect(service.recordCreation(1, false)).resolves.toBeUndefined();
    await expect(service.recordTokens({ input: 1, output: 2 })).resolves.toBeUndefined();
  });

  it('bounds telemetry latency when the shared Redis client never becomes ready', async () => {
    jest.useFakeTimers();
    try {
      const queue = { client: new Promise(() => undefined) };
      const service = new MetricsService(queue as never, queue as never, queue as never);
      const recording = service.recordTokens({ input: 1, output: 2 });
      await jest.advanceTimersByTimeAsync(1000);
      await expect(recording).resolves.toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects a snapshot when Redis does not answer within one second', async () => {
    jest.useFakeTimers();
    try {
      const queue = {
        name: 'migration-queue',
        client: new Promise(() => undefined),
        getJobCounts: () => new Promise(() => undefined),
        isPaused: () => new Promise(() => undefined),
      };
      const service = new MetricsService(queue as never, queue as never, queue as never);
      const reading = service.snapshot();
      const assertion = expect(reading).rejects.toThrow('Metric write timed out');
      await jest.advanceTimersByTimeAsync(1000);
      await assertion;
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects a snapshot when Redis refuses the read', async () => {
    const queue = {
      name: 'migration-queue',
      client: Promise.resolve({ hgetall: () => Promise.reject(new Error('Redis unavailable')) }),
      getJobCounts: jest.fn().mockResolvedValue({}),
      isPaused: jest.fn().mockResolvedValue(false),
    };
    const service = new MetricsService(queue as never, queue as never, queue as never);
    await expect(service.snapshot()).rejects.toThrow('Redis unavailable');
  });

  it('absorbs a telemetry write that fails after the deadline', async () => {
    jest.useFakeTimers();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      let rejectExec: (error: Error) => void = () => undefined;
      const exec = new Promise<never>((_resolve, reject) => {
        rejectExec = reject;
      });
      const queue = {
        client: Promise.resolve({
          multi: () => ({ hincrbyfloat: jest.fn(), exec: () => exec }),
        }),
      };
      const service = new MetricsService(queue as never, queue as never, queue as never);
      const recording = service.recordCreation(1, false);
      await jest.advanceTimersByTimeAsync(1000);
      await expect(recording).resolves.toBeUndefined();
      jest.useRealTimers();
      rejectExec(new Error('late Redis failure'));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      jest.useRealTimers();
    }
  });

  it('absorbs a snapshot read that fails after the deadline', async () => {
    jest.useFakeTimers();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      let rejectCounts: (error: Error) => void = () => undefined;
      const counts = new Promise<never>((_resolve, reject) => {
        rejectCounts = reject;
      });
      const queue = {
        name: 'migration-queue',
        client: new Promise(() => undefined),
        getJobCounts: () => counts,
        isPaused: () => new Promise(() => undefined),
      };
      const service = new MetricsService(queue as never, queue as never, queue as never);
      const reading = service.snapshot();
      const assertion = expect(reading).rejects.toThrow('Metric write timed out');
      await jest.advanceTimersByTimeAsync(1000);
      await assertion;
      jest.useRealTimers();
      rejectCounts(new Error('late Redis failure'));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      jest.useRealTimers();
    }
  });

  it('returns zero counters before workers have produced telemetry', async () => {
    expect((await setup().service.snapshot()).sandbox.count).toBe(0);
    expect((await setup().service.snapshot()).tokens).toEqual({ input: 0, output: 0 });
  });
});
