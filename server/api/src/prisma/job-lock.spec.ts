import { Client } from 'pg';
import { PrismaService } from './prisma.service';

jest.mock('pg', () => ({ ...jest.requireActual<object>('pg'), Client: jest.fn() }));

it('holds the job lock until processing finishes and releases it on error', async () => {
  const events: string[] = [];
  const connection = {
    on: jest.fn(),
    connect: jest.fn().mockResolvedValue(undefined),
    query: jest.fn().mockImplementation(() => {
      events.push('lock');
      return Promise.resolve();
    }),
    end: jest.fn().mockImplementation(() => {
      events.push('release');
      return Promise.resolve();
    }),
  };
  jest.mocked(Client).mockImplementation(() => connection as never);
  await expect(
    PrismaService.prototype.withJobLock('job', async () => {
      events.push('processing');
      await Promise.resolve();
      throw new Error('crash');
    }),
  ).rejects.toThrow('crash');
  expect(connection.query).toHaveBeenCalledWith(
    'SELECT pg_advisory_lock(hashtextextended($1, 0))',
    ['job'],
  );
  expect(events).toEqual(['lock', 'processing', 'release']);
});

it('still runs the callback after the lock is acquired when the session is already aborted', async () => {
  const events: string[] = [];
  let onError: (error: Error) => void = () => undefined;
  const connection = {
    on: jest.fn((event: string, handler: (error: Error) => void) => {
      if (event === 'error') onError = handler;
    }),
    connect: jest.fn().mockResolvedValue(undefined),
    query: jest.fn().mockImplementation(() => {
      events.push('lock');
      onError(new Error('lock session lost'));
      return Promise.resolve();
    }),
    end: jest.fn().mockImplementation(() => {
      events.push('release');
      return Promise.resolve();
    }),
  };
  jest.mocked(Client).mockImplementation(() => connection as never);
  await expect(
    PrismaService.prototype.withJobLock('job', (signal) => {
      events.push('processing');
      expect(signal.aborted).toBe(true);
      return Promise.resolve();
    }),
  ).rejects.toThrow('lock session lost');
  expect(events).toEqual(['lock', 'processing', 'release']);
});

it('does not run the callback when connect fails before the lock', async () => {
  const connection = {
    on: jest.fn(),
    connect: jest.fn().mockRejectedValue(new Error('connect failed')),
    query: jest.fn(),
    end: jest.fn(),
  };
  jest.mocked(Client).mockImplementation(() => connection as never);
  const run = jest.fn();
  await expect(PrismaService.prototype.withJobLock('job', run)).rejects.toThrow('connect failed');
  expect(run).not.toHaveBeenCalled();
  expect(connection.query).not.toHaveBeenCalled();
  expect(connection.end).not.toHaveBeenCalled();
});

it('runs the try-lock callback only when the lock is free', async () => {
  const connection = {
    on: jest.fn(),
    connect: jest.fn().mockResolvedValue(undefined),
    query: jest.fn().mockResolvedValue({ rows: [{ locked: true }] }),
    end: jest.fn().mockResolvedValue(undefined),
  };
  jest.mocked(Client).mockImplementation(() => connection as never);
  const run = jest.fn().mockResolvedValue(undefined);
  await expect(PrismaService.prototype.withJobTryLock('job', run)).resolves.toBe(true);
  expect(connection.on).toHaveBeenCalledWith('error', expect.any(Function));
  expect(connection.query).toHaveBeenCalledWith(
    'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked',
    ['job'],
  );
  expect(run).toHaveBeenCalledWith(expect.any(AbortSignal), connection);
  expect(connection.end).toHaveBeenCalled();
});

it('rejects the try-lock when the session dies after the lock is acquired', async () => {
  let onError: (error: Error) => void = () => undefined;
  const connection = {
    on: jest.fn((event: string, handler: (error: Error) => void) => {
      if (event === 'error') onError = handler;
    }),
    connect: jest.fn().mockResolvedValue(undefined),
    query: jest.fn().mockImplementation(() => {
      onError(new Error('lock session lost'));
      return Promise.resolve({ rows: [{ locked: true }] });
    }),
    end: jest.fn().mockResolvedValue(undefined),
  };
  jest.mocked(Client).mockImplementation(() => connection as never);
  const run = jest.fn().mockResolvedValue(undefined);
  await expect(PrismaService.prototype.withJobTryLock('job', run)).rejects.toThrow(
    'lock session lost',
  );
  expect(run).toHaveBeenCalledWith(expect.any(AbortSignal), connection);
  expect(connection.end).toHaveBeenCalled();
});

it('does not run the try-lock callback when connect fails or the lock is held', async () => {
  const refused = {
    on: jest.fn(),
    connect: jest.fn().mockRejectedValue(new Error('connect failed')),
    query: jest.fn(),
    end: jest.fn(),
  };
  jest.mocked(Client).mockImplementation(() => refused as never);
  const run = jest.fn();
  await expect(PrismaService.prototype.withJobTryLock('job', run)).resolves.toBe(false);
  expect(run).not.toHaveBeenCalled();
  expect(refused.query).not.toHaveBeenCalled();
  expect(refused.end).not.toHaveBeenCalled();

  const held = {
    on: jest.fn(),
    connect: jest.fn().mockResolvedValue(undefined),
    query: jest.fn().mockResolvedValue({ rows: [{ locked: false }] }),
    end: jest.fn().mockResolvedValue(undefined),
  };
  jest.mocked(Client).mockImplementation(() => held as never);
  await expect(PrismaService.prototype.withJobTryLock('job', run)).resolves.toBe(false);
  expect(run).not.toHaveBeenCalled();
  expect(held.end).toHaveBeenCalled();
});

it('does not run the callback when the lock query fails', async () => {
  const connection = {
    on: jest.fn(),
    connect: jest.fn().mockResolvedValue(undefined),
    query: jest.fn().mockRejectedValue(new Error('lock failed')),
    end: jest.fn().mockResolvedValue(undefined),
  };
  jest.mocked(Client).mockImplementation(() => connection as never);
  const run = jest.fn();
  await expect(PrismaService.prototype.withJobLock('job', run)).rejects.toThrow('lock failed');
  expect(run).not.toHaveBeenCalled();
  expect(connection.end).toHaveBeenCalled();
});
