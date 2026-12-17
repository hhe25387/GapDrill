import { readdirSync, readFileSync } from 'node:fs'
import { RULES } from '@shared/rules'

const vercel = JSON.parse(readFileSync('vercel.json', 'utf8')) as { functions: Record<string, { maxDuration: number }> }
const AI_ROUTES = ['api/interview/question.ts', 'api/interview/swap.ts', 'api/interview/evaluate.ts', 'api/interview/coach.ts']

test('AI routes run longer than one full AI step', () => {
  for (const r of AI_ROUTES) expect(vercel.functions[r].maxDuration, r).toBe(RULES.API_AI_MAX_DURATION_S)
  expect(RULES.API_AI_MAX_DURATION_S).toBeGreaterThan(RULES.STEP_BUDGET_S)
  expect(RULES.AI_ATTEMPT_TIMEOUT_S).toBeLessThanOrEqual(RULES.STEP_BUDGET_S)
})

test('every other route uses the short limit', () => {
  for (const [r, f] of Object.entries(vercel.functions)) {
    if (!AI_ROUTES.includes(r)) expect(f.maxDuration, r).toBe(RULES.API_MAX_DURATION_S)
  }
})

test('the client waits longer than the server may run', () => {
  expect(RULES.CLIENT_AI_TIMEOUT_S).toBeGreaterThan(RULES.API_AI_MAX_DURATION_S)
  expect(RULES.CLIENT_API_TIMEOUT_S).toBeGreaterThan(RULES.API_MAX_DURATION_S)
})

test('the Hobby plan deploys at most 12 functions, and vercel.json names only files that exist', () => {
  const files = (readdirSync('api', { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).map((f) => `api/${f}`)
  expect(files.length).toBeLessThanOrEqual(12)
  for (const r of Object.keys(vercel.functions)) expect(files, r).toContain(r)
  for (const f of files) expect(Object.keys(vercel.functions), f).toContain(f)
})
