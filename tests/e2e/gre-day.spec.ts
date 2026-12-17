import { test, expect } from '@playwright/test'
import { signUp, signIn, rate } from './support'
import { sql, createAccount } from './db'

test('first day: a group of 5 new words, the wrap-up recall, and GRE done on Today', async ({ page }) => {
  await signUp(page)
  await page.goto('/gre')
  for (let i = 0; i < 5; i++) {
    await expect(page.locator('.zh').first()).toBeVisible() // new words show the meaning straight away
    await page.locator('button.learned').click()
  }
  await expect(page.getByText(/组末回顾/)).toBeVisible()
  for (let i = 0; i < 5; i++) await rate(page, 2)
  await expect(page.getByText('今天的 GRE 完成了')).toBeVisible()
  await page.goto('/')
  await expect(page.locator('[data-gre]')).toContainText('今天 5 / 5 张')
  await expect(page.locator('[data-gre]')).toHaveClass(/done/)
})

test('reviews: forgetting moves the word back two levels and brings it back once in the wrap-up', async ({ page }) => {
  const acct = await createAccount()
  const words = await sql<{ id: number; word: string }>(`select id, word from gre_words where word in ('tenacious', 'frugal') order by word`)
  // Everything else learned long ago, so only these two are due.
  await sql(`insert into gre_progress (user_id, word_id, step, due_on, introduced_on, last_reviewed_on)
             select $1, id, 5, current_date + 400, current_date - 400, current_date - 400 from gre_words where not (word = any($2))`,
    [acct.userId, words.map((w) => w.word)])
  for (const w of words)
    await sql(`insert into gre_progress (user_id, word_id, step, due_on, introduced_on, last_reviewed_on)
               values ($1, $2, 3, current_date - 1, current_date - 60, current_date - 22)`, [acct.userId, w.id])
  await signIn(page, acct.email, acct.password)
  await page.goto('/gre')

  await expect(page.locator('.zh')).toHaveCount(0) // front shows the word only
  const first = (await page.locator('.word').textContent())!.trim()
  await rate(page, 0)
  await expect(page.locator('.why')).toContainText('忘了')
  await rate(page, 2)
  await expect(page.getByText(/组末回顾/)).toBeVisible()
  await expect(page.locator('.word')).toHaveText(first)
  await rate(page, 1)
  await expect(page.getByRole('heading', { name: /完成了/ })).toBeVisible()

  const rows = await sql<{ word: string; step: number; lapses: number; due_in: number }>(
    `select w.word, p.step, p.lapses, (p.due_on - l.day) due_in from gre_progress p join gre_words w on w.id = p.word_id
       join daily_log l on l.user_id = p.user_id where p.user_id = $1 and w.word = any($2) order by w.word`,
    [acct.userId, words.map((w) => w.word)])
  const forgotten = rows.find((r) => r.word === first)!
  const easy = rows.find((r) => r.word !== first)!
  expect(forgotten).toMatchObject({ step: 1, lapses: 1, due_in: 1 })
  expect(easy).toMatchObject({ step: 4, lapses: 0, due_in: 45 })
  const kinds = await sql(`select kind from gre_attempts where user_id = $1 order by id`, [acct.userId])
  expect(kinds.map((k) => k.kind)).toEqual(['review', 'review', 'relearn'])
})

test('refreshing mid-group resumes with what is left', async ({ page }) => {
  await signUp(page)
  await page.goto('/gre')
  await page.locator('button.learned').click()
  await page.locator('button.learned').click()
  await expect(page.getByText('本组 3 / 5')).toBeVisible()
  await page.reload()
  await expect(page.getByText('本组 1 / 3')).toBeVisible()
})

test('signed-out visitors are sent to login', async ({ page }) => {
  await page.goto('/progress')
  await expect(page).toHaveURL(/\/login$/)
})
