import { randomUUID } from 'node:crypto'
import { expect, type Page } from '@playwright/test'

export async function signUp(page: Page) {
  await page.goto('/login')
  await page.getByRole('button', { name: 'Create account' }).click()
  await page.getByLabel('Email').fill(`e2e-${randomUUID()}@test.local`)
  await page.getByLabel('Password').fill('e2e-password-123')
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByRole('heading', { name: /Today/ })).toBeVisible()
}

export async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { name: /Today/ })).toBeVisible()
}

/** Reveals the answer on a review card and rates it. */
export async function rate(page: Page, grade: 0 | 1 | 2) {
  await page.locator('button.reveal').click()
  await page.locator(`[data-grade="${grade}"]`).click()
}

/** Records one take of about `seconds` on the interview page and waits until it is listed. */
export async function recordTake(page: Page, seconds: number) {
  await page.locator('button.record').click()
  await expect(page.locator('button.record')).toContainText('停止')
  await page.waitForTimeout(seconds * 1000)
  await page.locator('button.record').click()
}

/** True once the page's <audio> has loaded metadata for its current source. */
export async function audioLoaded(page: Page) {
  await expect.poll(() => page.locator('audio').evaluate((a: HTMLAudioElement) => a.readyState >= 1 && a.duration > 0), { timeout: 15_000 }).toBe(true)
}
