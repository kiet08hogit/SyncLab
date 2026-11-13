import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import * as dotenv from 'dotenv';
import { Client } from 'pg';

dotenv.config();

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL is not set');
    }

    const adapter = new PrismaPg({ connectionString });
    super({ adapter });
  }

  /** Session lock survives transaction boundaries and serializes attempts across workers. */
  async withJobLock<T>(
    jobId: string,
    run: (signal: AbortSignal, client: Client) => Promise<T>,
  ): Promise<T> {
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    // pg emits connection errors separately from query rejections.
    const controller = new AbortController();
    client.on('error', (error: Error) => {
      controller.abort(error);
    });
    await client.connect();
    try {
      await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [jobId]);
      controller.signal.throwIfAborted();
      const result = await run(controller.signal, client);
      controller.signal.throwIfAborted();
      return result;
    } finally {
      await client.end();
    }
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
