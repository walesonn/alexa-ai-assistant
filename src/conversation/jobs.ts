import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface PendingJob {
  id: string;
  userId: string;
  status: "pending" | "completed" | "failed";
  result?: string;
  createdAt: number;
  expiresAt: number;
}

export interface JobStore {
  create(job: PendingJob): Promise<void>;
  finish(id: string, result: string, failed: boolean): Promise<void>;
  takeCompleted(userId: string, now: number): Promise<PendingJob | undefined>;
}

export interface BackgroundExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  run(): Promise<unknown>;
  first<T>(): Promise<T | null>;
}

export interface D1DatabaseBinding {
  prepare(query: string): D1Statement;
}

export class D1JobStore implements JobStore {
  constructor(private readonly db: D1DatabaseBinding) {}

  async create(job: PendingJob): Promise<void> {
    await this.db.prepare(
      "INSERT INTO conversation_jobs (id, user_id, status, result, created_at, expires_at) VALUES (?, ?, 'pending', NULL, ?, ?)",
    ).bind(job.id, job.userId, job.createdAt, job.expiresAt).run();
  }

  async finish(id: string, result: string, failed: boolean): Promise<void> {
    await this.db.prepare(
      "UPDATE conversation_jobs SET status = ?, result = ? WHERE id = ? AND status = 'pending'",
    ).bind(failed ? "failed" : "completed", failed ? `[task failed] ${result}` : result, id).run();
  }

  async takeCompleted(userId: string, now: number): Promise<PendingJob | undefined> {
    await this.db.prepare(
      "UPDATE conversation_jobs SET status = 'failed', result = '[task failed] That request expired before it could be completed.' WHERE status = 'pending' AND expires_at <= ?",
    ).bind(now).run();
    await this.db.prepare(
      "UPDATE conversation_jobs SET status = 'failed', result = '[task failed] That result expired before you could retrieve it.' WHERE status = 'completed' AND expires_at <= ?",
    ).bind(now).run();
    const row = await this.db.prepare(
      "UPDATE conversation_jobs SET status = 'delivered' WHERE id = (SELECT id FROM conversation_jobs WHERE user_id = ? AND status IN ('completed', 'failed') ORDER BY created_at LIMIT 1) RETURNING id, user_id AS userId, status, result, created_at AS createdAt, expires_at AS expiresAt",
    ).bind(userId).first<{
      id: string; userId: string; status: "delivered"; result: string;
      createdAt: number; expiresAt: number;
    }>();
    if (!row) return undefined;
    return {
      ...row,
      status: row.result.startsWith("[task failed]") ? "failed" : "completed",
      result: row.result.replace(/^\[task failed\] /, ""),
    };
  }
}

export function createJobId(): string {
  return crypto.randomUUID();
}

interface SqliteJobRow {
  id: string;
  user_id: string;
  status: string;
  result: string | null;
  created_at: number;
  expires_at: number;
}

export class SqliteJobStore implements JobStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    const databasePath = resolve(path);
    mkdirSync(dirname(databasePath), { recursive: true });
    this.db = new DatabaseSync(databasePath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS conversation_jobs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed', 'delivered')),
        result TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS conversation_jobs_user_status_created
        ON conversation_jobs (user_id, status, created_at);
      UPDATE conversation_jobs
        SET status = 'failed', result = '[task failed] The server restarted before this request finished.'
        WHERE status = 'pending';
    `);
  }

  async create(job: PendingJob): Promise<void> {
    this.db.prepare(
      "INSERT INTO conversation_jobs (id, user_id, status, result, created_at, expires_at) VALUES (?, ?, 'pending', NULL, ?, ?)",
    ).run(job.id, job.userId, job.createdAt, job.expiresAt);
  }

  async finish(id: string, result: string, failed: boolean): Promise<void> {
    this.db.prepare(
      "UPDATE conversation_jobs SET status = ?, result = ? WHERE id = ? AND status = 'pending'",
    ).run(failed ? "failed" : "completed", failed ? `[task failed] ${result}` : result, id);
  }

  async takeCompleted(userId: string, now: number): Promise<PendingJob | undefined> {
    this.db.prepare(
      "UPDATE conversation_jobs SET status = 'failed', result = '[task failed] That request expired before it could be completed.' WHERE status = 'pending' AND expires_at <= ?",
    ).run(now);
    this.db.prepare(
      "UPDATE conversation_jobs SET status = 'failed', result = '[task failed] That result expired before you could retrieve it.' WHERE status = 'completed' AND expires_at <= ?",
    ).run(now);

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare(
        "SELECT id, user_id, status, result, created_at, expires_at FROM conversation_jobs WHERE user_id = ? AND status IN ('completed', 'failed') ORDER BY created_at LIMIT 1",
      ).get(userId) as SqliteJobRow | undefined;
      if (!row) {
        this.db.exec("COMMIT");
        return undefined;
      }
      this.db.prepare("UPDATE conversation_jobs SET status = 'delivered' WHERE id = ?").run(row.id);
      this.db.exec("COMMIT");
      const result = row.result ?? "That request finished without a result.";
      return {
        id: row.id,
        userId: row.user_id,
        status: result.startsWith("[task failed]") ? "failed" : "completed",
        result: result.replace(/^\[task failed\] /, ""),
        createdAt: row.created_at,
        expiresAt: row.expires_at,
      };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }
}
