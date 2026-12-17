// Import a GRE word list into Supabase.
//   npx tsx scripts/import-gre.ts [path] [--env <file>]   (defaults: private/gre-words.csv, .env.local)
// Reads VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from the environment, else from the env file.
// Exits 1 if any row was rejected (the valid rows are still imported).
import { existsSync, readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'
import { parseGreCsv } from '../shared/greCsv'

const args = process.argv.slice(2)
const envFlag = args.indexOf('--env')
const envFile = envFlag >= 0 ? args.splice(envFlag, 2)[1] : '.env.local'
if (!process.env.SUPABASE_SERVICE_ROLE_KEY && existsSync(envFile)) process.loadEnvFile(envFile)
const url = process.env.VITE_SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) {
  console.error('Set VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (in .env.local).')
  process.exit(1)
}

const path = args[0] ?? 'private/gre-words.csv'
const { rows, errors } = parseGreCsv(readFileSync(path, 'utf8'))
for (const e of errors) console.error(`line ${e.line}: ${e.message}`)

const db = createClient(url, key, { auth: { persistSession: false } })
for (let i = 0; i < rows.length; i += 500) {
  const { error } = await db.from('gre_words').upsert(rows.slice(i, i + 500), { onConflict: 'word' })
  if (error) {
    console.error(`upsert failed at row ${i + 1}: ${error.message}`)
    process.exit(1)
  }
}
console.log(`imported ${rows.length}, errors ${errors.length}`)
if (errors.length) process.exitCode = 1
