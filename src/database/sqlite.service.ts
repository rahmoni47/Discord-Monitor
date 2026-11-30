import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface SqliteStatement {
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Record<string, unknown>[];
}

export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

@Injectable()
export class SqliteService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SqliteService.name);
  private db!: SqliteDatabase;

  constructor(private readonly configService: ConfigService) {}

  onModuleInit(): void {
    const dbPath = this.configService.get<string>('DATABASE_PATH') ?? './data/meetings.db';
    if (dbPath !== ':memory:') {
      const dir = path.dirname(path.resolve(dbPath));
      fs.mkdirSync(dir, { recursive: true });
    }

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { DatabaseSync } = require('node:sqlite') as {
      DatabaseSync: new (location: string) => SqliteDatabase;
    };

    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.createTables();
    this.logger.log(`SQLite database initialized at ${dbPath}`);
  }

  onModuleDestroy(): void {
    if (this.db) {
      this.db.close();
    }
  }

  getDatabase(): SqliteDatabase {
    return this.db;
  }

  private createTables(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meetings (
        id TEXT PRIMARY KEY,
        guild_id TEXT NOT NULL,
        guild_name TEXT NOT NULL,
        voice_channel_id TEXT NOT NULL,
        voice_channel_name TEXT NOT NULL,
        report_channel_id TEXT,
        started_by_user_id TEXT,
        started_by_username TEXT,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        end_reason TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_meetings_guild_status
        ON meetings (guild_id, status);

      CREATE INDEX IF NOT EXISTS idx_meetings_channel_status
        ON meetings (voice_channel_id, status);

      CREATE TABLE IF NOT EXISTS participant_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        meeting_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        username TEXT NOT NULL,
        display_name TEXT NOT NULL,
        joined_at TEXT NOT NULL,
        left_at TEXT,
        duration_ms INTEGER,
        join_reason TEXT NOT NULL,
        leave_reason TEXT,
        FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_meeting_user
        ON participant_sessions (meeting_id, user_id);

      CREATE TABLE IF NOT EXISTS attendance_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        meeting_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        username TEXT NOT NULL,
        display_name TEXT NOT NULL,
        event_type TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        reason TEXT NOT NULL,
        session_id INTEGER,
        FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_events_meeting_time
        ON attendance_events (meeting_id, timestamp, id);
    `);
  }
}
