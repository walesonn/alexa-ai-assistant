import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { errorFields, logEvent } from "../observability/logger";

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
    const startedAt = Date.now();
    try {
      await this.db.prepare(
        "INSERT INTO conversation_jobs (id, user_id, status, result, created_at, expires_at) VALUES (?, ?, 'pending', NULL, ?, ?)",
      ).bind(job.id, job.userId, job.createdAt, job.expiresAt).run();
      logEvent("info", "jobs.created", { jobId: job.id, store: "d1", durationMs: Date.now() - startedAt });
    } catch (error) {
      logEvent("error", "jobs.create_failed", { jobId: job.id, store: "d1", durationMs: Date.now() - startedAt, ...errorFields(error) });
      throw error;
    }
  }

  async finish(id: string, result: string, failed: boolean): Promise<void> {
    const startedAt = Date.now();
    try {
      await this.db.prepare(
        "UPDATE conversation_jobs SET status = ?, result = ? WHERE id = ? AND status = 'pending'",
      ).bind(failed ? "failed" : "completed", failed ? `[task failed] ${result}` : result, id).run();
      logEvent("info", "jobs.finished", { jobId: id, store: "d1", status: failed ? "failed" : "completed", durationMs: Date.now() - startedAt });
    } catch (error) {
      logEvent("error", "jobs.finish_failed", { jobId: id, store: "d1", durationMs: Date.now() - startedAt, ...errorFields(error) });
      throw error;
    }
  }

  async takeCompleted(userId: string, now: number): Promise<PendingJob | undefined> {
    const startedAt = Date.now();
    try {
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
      if (!row) {
        logEvent("info", "jobs.poll.completed", { store: "d1", result: "none", durationMs: Date.now() - startedAt });
        return undefined;
      }
      const job: PendingJob = {
        ...row,
        status: row.result.startsWith("[task failed]") ? "failed" : "completed",
        result: row.result.replace(/^\[task failed\] /, ""),
      };
      logEvent("info", "jobs.poll.completed", { jobId: job.id, store: "d1", result: job.status, durationMs: Date.now() - startedAt });
      return job;
    } catch (error) {
      logEvent("error", "jobs.poll.failed", { store: "d1", durationMs: Date.now() - startedAt, ...errorFields(error) });
      throw error;
    }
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
    const startedAt = Date.now();
    try {
      this.db.prepare(
        "INSERT INTO conversation_jobs (id, user_id, status, result, created_at, expires_at) VALUES (?, ?, 'pending', NULL, ?, ?)",
      ).run(job.id, job.userId, job.createdAt, job.expiresAt);
      logEvent("info", "jobs.created", { jobId: job.id, store: "sqlite", durationMs: Date.now() - startedAt });
    } catch (error) {
      logEvent("error", "jobs.create_failed", { jobId: job.id, store: "sqlite", durationMs: Date.now() - startedAt, ...errorFields(error) });
      throw error;
    }
  }

  async finish(id: string, result: string, failed: boolean): Promise<void> {
    const startedAt = Date.now();
    try {
      this.db.prepare(
        "UPDATE conversation_jobs SET status = ?, result = ? WHERE id = ? AND status = 'pending'",
      ).run(failed ? "failed" : "completed", failed ? `[task failed] ${result}` : result, id);
      logEvent("info", "jobs.finished", { jobId: id, store: "sqlite", status: failed ? "failed" : "completed", durationMs: Date.now() - startedAt });
    } catch (error) {
      logEvent("error", "jobs.finish_failed", { jobId: id, store: "sqlite", durationMs: Date.now() - startedAt, ...errorFields(error) });
      throw error;
    }
  }

  async takeCompleted(userId: string, now: number): Promise<PendingJob | undefined> {
    const startedAt = Date.now();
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
        logEvent("info", "jobs.poll.completed", { store: "sqlite", result: "none", durationMs: Date.now() - startedAt });
        return undefined;
      }
      this.db.prepare("UPDATE conversation_jobs SET status = 'delivered' WHERE id = ?").run(row.id);
      this.db.exec("COMMIT");
      const result = row.result ?? "That request finished without a result.";
      const job: PendingJob = {
        id: row.id,
        userId: row.user_id,
        status: result.startsWith("[task failed]") ? "failed" : "completed",
        result: result.replace(/^\[task failed\] /, ""),
        createdAt: row.created_at,
        expiresAt: row.expires_at,
      };
      logEvent("info", "jobs.poll.completed", { jobId: job.id, store: "sqlite", result: job.status, durationMs: Date.now() - startedAt });
      return job;
    } catch (error) {
      this.db.exec("ROLLBACK");
      logEvent("error", "jobs.poll.failed", { store: "sqlite", durationMs: Date.now() - startedAt, ...errorFields(error) });
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }
}
