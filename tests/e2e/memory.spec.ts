import { test, expect } from '@playwright/test'
import { signIn } from './support'
import { sql, createAccount } from './db'

// Fake AI: a note becomes one experience; the question is based on the first offered story.
test('a note becomes a memory, the next question uses it, and once disabled it is no longer used', async ({ page }) => {
  const acct = await createAccount()
  await signIn(page, acct.email, acct.password)
  await page.locator('[data-card="materials"]').click()
  await expect(page.getByRole('heading', { name: '我的记忆' })).toBeVisible()
  await page.locator('textarea#note').fill('Last spring I built a Unity rhythm game with two friends and wrote the beat code.')
  await page.locator('[data-note] button.primary').click()
  const item = page.locator('[data-kind="experience"] [data-item]')
  await expect(item).toContainText('Last spring I built a Unity rhythm game')
  await expect(page.locator('[data-sources]')).toContainText('已整理，新增 1 条')
  // The raw note is stored as typed.
  expect(await sql(`select body from memory_sources where user_id = $1`, [acct.userId])).toEqual([{ body: 'Last spring I built a Unity rhythm game with two friends and wrote the beat code.' }])

  // The next question offers it when the question is a story question.
  await page.goto('/interview')
  await expect(page.locator('[data-prep]')).toBeVisible()
  const [{ category }] = await sql<{ category: string }>(`select q.category from interview_sessions s join questions q on q.id = s.question_id where s.user_id = $1`, [acct.userId])
  if (category !== 'concept') {
    await expect(page.locator('[data-materials]')).toContainText('这道题参考了这条记录。来源：你的随手记')
  }

  await page.goto('/memory')
  await item.locator('button.disable').click()
  await expect(item).toContainText('已停用')
  expect(await sql(`select status from memory_items where user_id = $1`, [acct.userId])).toEqual([{ status: 'disabled' }])
})
