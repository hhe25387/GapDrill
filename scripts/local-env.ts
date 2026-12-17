// Writes .env.development.local for the running local Supabase (git-ignored; `vite` dev mode prefers it
// over .env.local, so hosted keys in .env.local are never overwritten). Run: npx tsx scripts/local-env.ts
import { execSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const s = JSON.parse(execSync('npx supabase status -o json', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))
writeFileSync('.env.development.local', [
  `VITE_SUPABASE_URL=${s.API_URL}`,
  `VITE_SUPABASE_ANON_KEY=${s.ANON_KEY}`,
  `SUPABASE_SERVICE_ROLE_KEY=${s.SERVICE_ROLE_KEY}`,
  '',
].join('\n'))
console.log('wrote .env.development.local for local Supabase')
