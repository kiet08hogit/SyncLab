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
