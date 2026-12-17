import { test, expect, type Page } from '@playwright/test'
import { signIn, recordTake } from './support'
import { sql, createAccount } from './db'

// The fake transcriber returns a 60-word invented answer; the fake AI scores it and gives two suggestions.

async function answerToday(page: Page) {
  await page.goto('/interview')
  await recordTake(page, 6)
  await expect(page.locator('[data-take]').first()).toContainText('第 1 段')
  await expect(page.locator('[data-take]').first()).toContainText('已上传')
  await page.locator('button.submit').click()
  await expect(page.getByText(/已提交 ✓（第 1 段）/)).toBeVisible()
}
const evalRow = async (userId: string) => (await sql<{ status: string; attempts: number; coaching_status: string; schedule_applied: boolean }>(
  `select e.status, e.attempts, e.coaching_status, s.schedule_applied from interview_evaluations e
   join interview_sessions s on s.id = e.session_id where e.user_id = $1`, [userId]))

test('full answer: scoring in progress, four scores with quotes, advice; a reload makes no new AI call', async ({ page }) => {
  const acct = await createAccount()
  await signIn(page, acct.email, acct.password)
  // Slow the first evaluate down so the in-progress state is visible.
  await page.route('**/api/interview/evaluate', async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue() })
  await answerToday(page)
  await expect(page.locator('[data-evaluation]')).toContainText('正在评分…')
  await expect(page.locator('[data-dim]')).toHaveCount(4)
  await expect(page.locator('[data-dim="relevance"]')).toContainText('切题')
  await expect(page.locator('[data-dim="relevance"] button.quote')).toContainText('In my second year')
  await expect(page.locator('[data-evaluation]')).toContainText('下次怎么改')
  await expect(page.locator('[data-advice] li')).toHaveCount(2)
  await expect(page.locator('[data-vocabulary]')).toContainText('improved the result')

  await page.unroute('**/api/interview/evaluate')
  await page.reload()
  await expect(page.locator('[data-dim]')).toHaveCount(4)
  await expect(page.locator('[data-advice] li')).toHaveCount(2)
  await expect(page.locator('[data-vocabulary]')).toContainText('improved the result')
  expect(await evalRow(acct.userId)).toEqual([{ status: 'valid', attempts: 1, coaching_status: 'valid', schedule_applied: true }])
  await page.goto('/')
  await expect(page.locator('[data-card="interview"]')).toContainText('已提交 · 已评分')
})

test('advice failure: scores stay visible, then 重新生成建议 brings the advice', async ({ page }) => {
  const acct = await createAccount('e2e-advicefail-')
  await signIn(page, acct.email, acct.password)
  await answerToday(page)
  await expect(page.locator('[data-dim]')).toHaveCount(4)
  await expect(page.locator('[data-evaluation]')).toContainText('建议生成失败')
  await page.locator('button.regen').click()
  await expect(page.locator('[data-advice] li')).toHaveCount(2)
  await expect(page.locator('[data-dim]')).toHaveCount(4)
})

/** One scored answer and its advice, then the question is due today. Returns the first suggestion's fix. */
async function makeRepeatDay(page: Page, uid: string) {
  await answerToday(page)
  await expect(page.locator('[data-advice] li')).toHaveCount(2)
  const firstAdvice = (await page.locator('[data-advice] li').first().locator('.fix').textContent())!.replace(/^→\s*/, '')
  // History: this practice plus an older new one (2 new in the last 5), moved into the past; the question due today.
  await sql(`update interview_sessions set day = day - 8, credited_day = credited_day - 8, submitted_at = submitted_at - interval '8 days' where user_id = $1`, [uid])
  await sql(`update daily_log set day = day - 8 where user_id = $1`, [uid])
  const [{ id: older }] = await sql<{ id: number }>(`insert into questions (user_id, category, text, competency, topic)
    values ($1, 'behavioral', 'An older practice question about teamwork.', 'teamwork', 'older practice') returning id`, [uid])
  await sql(`insert into interview_sessions (user_id, day, question_id, mode, status, submitted_at, credited_day)
    values ($1, current_practice_day($1) - 20, $2, 'assisted', 'submitted', now() - interval '20 days', current_practice_day($1) - 20)`, [uid, older])
  // The account's own time zone (the browser's): outside a request the database cannot tell, and would use UTC.
  await sql(`update questions q set repeat_due_on = practice_day(now(), (select p.timezone from profiles p where p.user_id = q.user_id))
             where q.user_id = $1 and q.repeat_state = 'scheduled'`, [uid])
  return firstAdvice
}

test('repeat day in mock: only a note before submit; the advice shows after submit', async ({ page }) => {
  const acct = await createAccount()
  await signIn(page, acct.email, acct.password)
  const firstAdvice = await makeRepeatDay(page, acct.userId)
  await page.goto('/')
  await page.goto('/interview')
  await expect(page.getByText(/复练 · 第 2 次/)).toBeVisible()
  await expect(page.locator('.modes button.on')).toContainText('模拟')
  await expect(page.locator('[data-last-advice]')).toHaveCount(0)
  await expect(page.getByText('提交后显示上次的建议')).toBeVisible()
  // Nothing from last time before answering: no scores, no advice, no transcript.
  await expect(page.locator('[data-advice], [data-dim], [data-transcript], [data-earlier-evaluation]')).toHaveCount(0)
  await recordTake(page, 6)
  await expect(page.locator('[data-take]').first()).toContainText('已上传')
  await page.locator('button.submit').click()
  await expect(page.locator('[data-last-advice]')).toBeVisible()
  await expect(page.locator('[data-last-advice]')).not.toContainText(firstAdvice)
  await page.locator('[data-last-advice] button.fold-toggle').click()
  await expect(page.locator('[data-last-advice]')).toContainText(firstAdvice)
  await expect(page.locator('[data-dim]')).toHaveCount(4)
})

test('repeat day switched to assisted: asks first, shows the advice, and cannot go back to mock', async ({ page }) => {
  const acct = await createAccount()
  await signIn(page, acct.email, acct.password)
  const firstAdvice = await makeRepeatDay(page, acct.userId)
  await page.goto('/')
  await page.goto('/interview')
  await page.getByRole('button', { name: /辅助/ }).click()
  await expect(page.locator('[data-last-advice]')).toHaveCount(0)
  await page.locator('button.confirm-assisted').click()
  // The prep card comes first; last time's advice waits, folded, and opens from the keyboard.
  await expect(page.locator('[data-prep] ~ [data-last-advice]')).toBeVisible()
  await expect(page.locator('[data-last-advice]')).not.toContainText(firstAdvice)
  await page.locator('[data-last-advice] button.fold-toggle').focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-last-advice]')).toContainText(firstAdvice)
  await expect(page.getByText('辅助模式完成不会推进这道题的复练阶段')).toBeVisible()
  await expect(page.getByRole('button', { name: /模拟/ })).toBeDisabled()
})

test('while recording, swap and submit are locked (audit F1)', async ({ page }) => {
  const acct = await createAccount()
  await signIn(page, acct.email, acct.password)
  await page.goto('/interview')
  await expect(page.locator('button.swap')).toBeEnabled()
  await page.locator('button.record').click()
  await expect(page.locator('button.record')).toContainText('停止')
  await expect(page.locator('button.swap')).toBeDisabled()
  await page.waitForTimeout(6000)
  await page.locator('button.record').click()
  await expect(page.locator('[data-take]').first()).toContainText('已上传')
  await page.locator('button.record').click()
  await expect(page.locator('button.record')).toContainText('停止')
  await expect(page.locator('button.submit')).toBeDisabled()
  await page.waitForTimeout(6000)
  await page.locator('button.record').click()
  await expect(page.locator('[data-take]')).toHaveCount(2)
  await expect(page.locator('button.submit')).toBeEnabled()
})

test('lost response on evaluate: the result appears after the status read; one valid evaluation', async ({ page }) => {
  const acct = await createAccount()
  await signIn(page, acct.email, acct.password)
  let first = true
  await page.route('**/api/interview/evaluate', async (route) => {
    if (!first) return route.continue()
    first = false
    await route.fetch() // the server scores and saves…
    await route.abort('failed') // …but the app never hears back
  })
  await answerToday(page)
  await expect(page.locator('[data-dim]')).toHaveCount(4)
  await expect(page.locator('[data-advice] li')).toHaveCount(2)
  expect(await evalRow(acct.userId)).toEqual([{ status: 'valid', attempts: 1, coaching_status: 'valid', schedule_applied: true }])
})

test('two failed earlier answers are both listed; one is ended from the list and leaves the count', async ({ page }) => {
  const acct = await createAccount()
  await signIn(page, acct.email, acct.password)
  await answerToday(page)
  await expect(page.locator('[data-advice] li')).toHaveCount(2)
  const uid = acct.userId
  // Turn it into a failed answer from 8 days ago, and add a second failed one from 12 days ago.
  await sql(`update interview_sessions set day = day - 8, credited_day = credited_day - 8, submitted_at = submitted_at - interval '8 days' where user_id = $1`, [uid])
  await sql(`update daily_log set day = day - 8 where user_id = $1`, [uid])
  await sql(`update interview_evaluations set status = 'error', error_code = 'quota', last_error_kind = 'quota', user_message = '额度', coaching_status = 'pending',
             score_relevance = null, score_structure = null, score_specificity = null, score_language = null, overall = null where user_id = $1`, [uid])
  const [{ id: older }] = await sql<{ id: number }>(`insert into questions (user_id, category, text, competency, topic)
    values ($1, 'behavioral', 'An older failed question about teamwork.', 'teamwork', 'older failed') returning id`, [uid])
  const [{ id: sid }] = await sql<{ id: string }>(`insert into interview_sessions (user_id, day, question_id, mode, status, selected_take_no, submitted_at, credited_day)
    values ($1, current_practice_day($1) - 12, $2, 'assisted', 'submitted', 1, now() - interval '12 days', current_practice_day($1) - 12) returning id`, [uid, older])
  await sql(`insert into interview_evaluations (user_id, session_id, status, error_code, last_error_kind, user_message, attempts)
    values ($1, $2, 'error', 'auth', 'auth', '配置', 1)`, [uid, sid])

  await page.goto('/interview')
  await expect(page.locator('[data-pending-list]')).toContainText('待处理的回答（2）')
  const rows = page.locator('[data-pending-row]')
  await expect(rows).toHaveCount(2)
  // Folded on arrival, including the answer the page selected by default, and still says it needs handling.
  await expect(page.locator('[data-evaluation]')).toHaveCount(0)
  await expect(rows.nth(0).locator('button.open')).toContainText('需要处理')
  await rows.nth(1).locator('button.open').click()
  await expect(rows.nth(1)).toContainText('配置')
  await rows.nth(1).locator('button.end').click()
  await rows.nth(1).locator('button.end-confirm').click()
  await expect(rows.nth(1)).toContainText('这次评价已结束')
  await expect(rows.nth(1).locator('button.open')).toContainText('已结束')
  await page.reload()
  await expect(page.locator('[data-pending-list]')).toContainText('待处理的回答（1）')
  const [{ s }] = await sql<{ s: string }>(`select status s from interview_evaluations where session_id = $1`, [sid])
  expect(s).toBe('abandoned')
})
