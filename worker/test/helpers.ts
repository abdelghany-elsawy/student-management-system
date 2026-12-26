import { applyD1Migrations } from 'cloudflare:test';
import migrations from '../migrations/0001_init.sql?raw';
import qrMigration from '../migrations/0002_student_qr.sql?raw';

export async function applyMigrations(db: D1Database): Promise<void> {
  await applySql(db, migrations);
  await applySql(db, qrMigration);
}

async function applySql(db: D1Database, sql: string): Promise<void> {
  const cleaned = sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  const statements = cleaned
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.startsWith('--'));
  for (const statement of statements) {
    await db.prepare(statement).run();
  }
  void applyD1Migrations;
}
