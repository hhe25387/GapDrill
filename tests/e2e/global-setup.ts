import { execSync } from 'node:child_process'
import pg from 'pg'

// Local Supabase only. Never resets the database (it may hold the owner's real local account):
// apply pending migrations and import the sample words only when no real word list is loaded
// (the sample overlaps the real list, and an upsert would overwrite those entries).
export default async function globalSetup() {
  execSync('npx supabase migration up --local', { stdio: 'ignore' })
  execSync('npx tsx scripts/local-env.ts', { stdio: 'ignore' })
  const db = new pg.Client(JSON.parse(execSync('npx supabase status -o json', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).DB_URL)
  await db.connect()
  const [{ n }] = (await db.query('select count(*)::int n from gre_words where rank < 100000')).rows
  await db.end()
  if (n <= 20) execSync('npx tsx scripts/import-gre.ts data/gre-sample.csv --env .env.development.local', { stdio: 'inherit' })
}
