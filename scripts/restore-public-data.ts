// Restore the public-schema data from a `supabase db dump --data-only --schema public` file (Plan 2a runbook).
//   npx tsx scripts/restore-public-data.ts <dump.sql>            → rehearsal: restores inside a transaction,
//                                                                  prints the learning-state fingerprint, rolls back
//   npx tsx scripts/restore-public-data.ts <dump.sql> --commit   → really restores (one transaction, all or nothing)
// Connection: SUPABASE_DB_URL (Supabase → Project Settings → Database → Connection string, URI, with your
// database password), from the environment or .env.local. Never printed. Only the public schema is touched;
// accounts (auth) are not.
import { existsSync, readFileSync } from 'node:fs'
import pg from 'pg'

const args = process.argv.slice(2)
const commit = args.includes('--commit')
const file = args.find((a) => !a.startsWith('--'))
if (!file || !existsSync(file)) {
  console.error('Usage: npx tsx scripts/restore-public-data.ts <dump.sql> [--commit]')
  process.exit(1)
}
if (!process.env.SUPABASE_DB_URL && existsSync('.env.local')) process.loadEnvFile('.env.local')
const url = process.env.SUPABASE_DB_URL
if (!url) {
  console.error('Set SUPABASE_DB_URL in .env.local (Supabase → Project Settings → Database → Connection string).')
  process.exit(1)
}

const dump = readFileSync(file, 'utf8')
if (/^COPY /m.test(dump)) {
  console.error('This dump uses COPY; make it without --use-copy (INSERT statements).')
  process.exit(1)
}
// Every public table that has rows in the dump is emptied first, then reloaded from it.
const tables = [...new Set([...dump.matchAll(/^INSERT INTO "public"\."([a-z_0-9]+)"/gm)].map((m) => m[1]))]
const fingerprint = readFileSync('scripts/learning-state-fingerprint.sql', 'utf8')

const db = new pg.Client({ connectionString: url })
await db.connect()
try {
  await db.query('begin')
  // All public tables, so rows created after the backup (e.g. new interview rows) are removed too.
  const { rows } = await db.query(`select tablename from pg_tables where schemaname = 'public'`)
  const all = rows.map((r) => `public."${r.tablename}"`).join(', ')
  if (all) await db.query(`truncate table ${all} restart identity cascade`)
  await db.query(dump)
  const fp = (await db.query(fingerprint)).rows[0]
  console.log(`tables reloaded: ${tables.join(', ') || '(none)'}`)
  console.log(`fingerprint after restore: ${JSON.stringify(fp)}`)
  if (commit) {
    await db.query('commit')
    console.log('RESTORED (committed).')
  } else {
    await db.query('rollback')
    console.log('Rehearsal only — rolled back, nothing changed. Add --commit to restore for real.')
  }
} catch (e) {
  await db.query('rollback').catch(() => {})
  console.error('Restore failed, nothing changed:', (e as Error).message)
  process.exitCode = 1
} finally {
  await db.end()
}
