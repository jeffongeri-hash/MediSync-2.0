import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaPg } from "@prisma/adapter-pg";
import { neonConfig } from "@neondatabase/serverless";
import { PrismaClient } from "@/generated/prisma/client";
import { parseEnv } from "@/env";

export type Db = PrismaClient;

/** Neon hosts use the serverless WebSocket driver. Local Postgres and CI use node-pg, one connection per instance. */
export function usesNeon(databaseUrl: string): boolean {
  try {
    return new URL(databaseUrl).hostname.endsWith("neon.tech");
  } catch {
    return false;
  }
}

export function createDb(databaseUrl = parseEnv().DATABASE_URL): Db {
  const adapter = usesNeon(databaseUrl)
    ? neonAdapter(databaseUrl)
    : new PrismaPg({ connectionString: databaseUrl, max: 1 });
  return new PrismaClient({ adapter });
}

function neonAdapter(databaseUrl: string) {
  const socket = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
  if (socket) neonConfig.webSocketConstructor = socket;
  return new PrismaNeon({ connectionString: databaseUrl });
}

// Reuse one client across Next.js dev hot reloads.
const globalForDb = globalThis as unknown as { medisyncDb?: Db };

export function getDb(): Db {
  globalForDb.medisyncDb ??= createDb();
  return globalForDb.medisyncDb;
}
