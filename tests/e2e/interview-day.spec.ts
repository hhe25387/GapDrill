import { test, expect } from '@playwright/test'
import { signUp, signIn, rate, recordTake, audioLoaded } from './support'
import { sql, createAccount } from './db'

const QUESTION = /Walk me through a course project/ // the fake AI's question

test('full day: record twice, reload, play from the cloud, choose take 2, submit; goal done with GRE', async ({ page }) => {
  await signUp(page)
  await page.goto('/interview')
  await expect(page.getByRole('heading', { name: QUESTION })).toBeVisible()
  await expect(page.locator('[data-prep]')).toBeVisible() // assisted mode shows the prep card first

  await recordTake(page, 6)
  await expect(page.locator('[data-take]').first()).toContainText('第 1 段')
  await recordTake(page, 6)
  await expect(page.locator('[data-take]').nth(1)).toContainText('第 2 段')

  await page.reload()
  const rows = page.locator('[data-take]')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText('已上传')
  await rows.nth(0).locator('button.play').click()
  await audioLoaded(page)
  expect(await page.locator('audio').getAttribute('src')).toMatch(/\/storage\/v1\/object\/sign\/recordings\//)

  await rows.nth(1).locator('input[type=radio]').check()
  await page.locator('button.submit').click()
  await expect(page.getByText(/已提交 ✓（第 2 段）/)).toBeVisible()
  await page.locator('[data-take]').nth(1).locator('button.play').click()
  await audioLoaded(page) // the submitted take still plays

  await page.goto('/')
  await expect(page.locator('[data-card="interview"]')).toContainText('已提交')
  await page.goto('/gre')
  for (let i = 0; i < 5; i++) await page.locator('button.learned').click()
  for (let i = 0; i < 5; i++) await rate(page, 2)
  await page.goto('/')
  await expect(page.locator('[data-goal]')).toContainText('今天都做完了')
  await expect(page.locator('[data-stat="streak"]')).toContainText('1')
})

test('second device: sees and plays the take; recording there needs a takeover first', async ({ browser }) => {
  const acct = await createAccount()
  const phone = await (await browser.newContext({ permissions: ['microphone'] })).newPage()
  await signIn(phone, acct.email, acct.password)
  await phone.goto('/interview')
  await recordTake(phone, 6)
  await expect(phone.locator('[data-take]').first()).toContainText('第 1 段')

  const laptop = await (await browser.newContext({ permissions: ['microphone'] })).newPage()
  await signIn(laptop, acct.email, acct.password)
  await laptop.goto('/interview')
  await expect(laptop.getByText('这次练习在另一台设备上进行')).toBeVisible()
  await laptop.locator('[data-take]').first().locator('button.play').click()
  await audioLoaded(laptop)

  await laptop.locator('button.takeover').click()
  await expect(laptop.getByText('这次练习在另一台设备上进行')).toHaveCount(0)
  await recordTake(laptop, 6)
  await expect(laptop.locator('[data-take]').nth(1)).toContainText('第 2 段')
  const [{ n }] = await sql<{ n: number }>(`select count(*)::int n from interview_takes where user_id = $1`, [acct.userId])
  expect(n).toBe(2)
})

test('lost response on submit: the page finds it submitted and starts scoring; the server counted it once', async ({ page }) => {
  const acct = await createAccount()
  await signIn(page, acct.email, acct.password)
  await page.goto('/interview')
  await recordTake(page, 6)
  await expect(page.locator('[data-take]').first()).toContainText('第 1 段')

  let first = true
  await page.route('**/api/interview/submit', async (route) => {
    if (!first) return route.continue()
    first = false
    await route.fetch() // reaches the server and commits…
    await route.abort() // …but the app never hears back
  })
  await page.locator('button.submit').click()
  // The re-read shows the submit landed: no second tap, and scoring starts by itself.
  await expect(page.getByText(/已提交 ✓/)).toBeVisible()
  await expect(page.locator('[data-dim]')).toHaveCount(4)
  const [r] = await sql(`select (select count(*)::int from interview_evaluations where user_id = $1) evals,
                                (select bool_or(interview_done) from daily_log where user_id = $1) done`, [acct.userId])
  expect(r).toEqual({ evals: 1, done: true })
})

test('offline recording stays on the device, then uploads when back online', async ({ page, context }) => {
  const acct = await createAccount()
  await signIn(page, acct.email, acct.password)
  await page.goto('/interview')
  await expect(page.getByRole('heading', { name: QUESTION })).toBeVisible()
  await context.setOffline(true)
  await recordTake(page, 6)
  const row = page.locator('[data-take]').first()
  await expect(row).toContainText('只在这台设备上')
  await expect(page.getByText('还可以录 2 段')).toBeVisible()
  await row.locator('button.play').click()
  await audioLoaded(page)

  await context.setOffline(false)
  await expect(row).toContainText('第 1 段', { timeout: 20_000 })
  await page.reload()
  await page.locator('[data-take]').first().locator('button.play').click()
  await audioLoaded(page)
})

test('a failed upload is retried without leaving the page or a new online event', async ({ page }) => {
  const acct = await createAccount()
  await signIn(page, acct.email, acct.password)
  await page.goto('/interview')
  await expect(page.getByRole('heading', { name: QUESTION })).toBeVisible()
  await page.route('**/api/takes/upload-url', (r) => r.abort())
  await recordTake(page, 6)
  const row = page.locator('[data-take]').first()
  await expect(row).toContainText('upload-url · 0')
  await page.unroute('**/api/takes/upload-url')
  await expect(row).toContainText('第 1 段', { timeout: 30_000 })
})

test('a take shorter than 5 s is not saved', async ({ page }) => {
  const acct = await createAccount()
  await signIn(page, acct.email, acct.password)
  await page.goto('/interview')
  await recordTake(page, 3)
  await expect(page.getByText('太短了，没有保存')).toBeVisible()
  await expect(page.locator('[data-take]')).toHaveCount(0)
})
