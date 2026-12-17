// "Server succeeded, client never got the response, user retries" must not double-count anything.
import { test, expect, type Page } from '@playwright/test'
import { sql, createAccount } from './db'
import { signIn, rate } from './support'

/** Lets the first matching request reach the server, then drops its response. */
async function dropFirstResponse(page: Page, pattern: string) {
  let dropped = false
  await page.route(pattern, async (route) => {
    if (dropped) return route.continue()
    dropped = true
    await route.fetch()
    await route.abort('failed')
  })
}

test('rating: lost response + retry → one attempt row, one ladder move, same attempt id', async ({ page }) => {
  const acct = await createAccount()
  await sql(`insert into gre_progress (user_id, word_id, step, due_on, introduced_on, last_reviewed_on)
             select $1, id, case when word = 'candid' then 2 else 5 end,
                    case when word = 'candid' then current_date - 1 else current_date + 400 end,
                    current_date - 400, case when word = 'candid' then current_date - 8 else current_date - 400 end
             from gre_words`, [acct.userId])
  await signIn(page, acct.email, acct.password)
  const bodies: string[] = []
  page.on('request', (r) => { if (r.url().includes('/rpc/gre_rate')) bodies.push(r.postData() ?? '') })
  await dropFirstResponse(page, '**/rest/v1/rpc/gre_rate')
  await page.goto('/gre')
  await rate(page, 1) // response lost
  await expect(page.getByRole('alert')).toBeVisible()
  await page.locator('[data-grade="1"]').click() // retry
  await expect(page.getByRole('heading', { name: /完成了/ })).toBeVisible()

  expect(bodies).toHaveLength(2)
  expect(JSON.parse(bodies[0]).p_client_attempt_id).toBe(JSON.parse(bodies[1]).p_client_attempt_id)
  expect(await sql(`select 1 from gre_attempts where user_id = $1`, [acct.userId])).toHaveLength(1)
  const [p] = await sql(`select step, reviews from gre_progress p join gre_words w on w.id = p.word_id where p.user_id = $1 and w.word = 'candid'`, [acct.userId])
  expect(p).toEqual({ step: 2, reviews: 1 })
  const [l] = await sql(`select cards_done from daily_log where user_id = $1`, [acct.userId])
  expect(l.cards_done).toBe(1)
})

test('learning: lost response + retry → the word is learned once and counted once', async ({ page }) => {
  const acct = await createAccount()
  await signIn(page, acct.email, acct.password)
  await dropFirstResponse(page, '**/rest/v1/rpc/gre_learn')
  await page.goto('/gre')
  await page.locator('button.learned').click()
  await expect(page.getByRole('alert')).toBeVisible()
  await page.locator('button.learned').click()
  await expect(page.getByText('本组 2 / 5')).toBeVisible()
  expect(await sql(`select 1 from gre_progress where user_id = $1`, [acct.userId])).toHaveLength(1)
  const [l] = await sql(`select cards_done from daily_log where user_id = $1`, [acct.userId])
  expect(l.cards_done).toBe(1)
})
