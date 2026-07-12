import Fastify from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { join } from 'path';
import { mkdirSync } from 'fs';
import { Db } from './db.js';
import { registerRoutes } from './routes.js';

const PORT = parseInt(process.env.PORT ?? '3847', 10);
const HOST = process.env.HOST ?? '0.0.0.0';
const DB_PATH = process.env.DB_PATH ?? join(process.cwd(), 'data', 'profile-bridge.db');
const MAX_BODY_SIZE = 5 * 1024 * 1024;

async function main(): Promise<void> {
  mkdirSync(join(process.cwd(), 'data'), { recursive: true });

  const db = new Db(DB_PATH);
  const app = Fastify({
    logger: true,
    bodyLimit: MAX_BODY_SIZE,
  });

  await app.register(cors, { origin: true });
  await app.register(rateLimit, {
    max: 200,
    timeWindow: '1 minute',
  });

  await registerRoutes(app, db);

  const shutdown = async () => {
    await app.close();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: PORT, host: HOST });
  console.log(`profile-bridge server listening on ${HOST}:${PORT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
