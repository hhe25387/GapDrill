import type { SupabaseClient } from '@supabase/supabase-js'
import { RULES } from '../../shared/rules.js'
import { must } from '../http.js'

const HOUR_MS = 3_600_000

/** Removes what it can; a failed batch stays for the next run and never stops the rest of the cleanup. */
async function removeObjects(admin: SupabaseClient, paths: string[]): Promise<void> {
  for (let i = 0; i < paths.length; i += 100) {
    try {
      const { error } = await admin.storage.from('recordings').remove(paths.slice(i, i + 100))
      if (error) console.warn(JSON.stringify({ route: 'cron/daily', code: 'storage_remove_failed' }))
    } catch {
      console.warn(JSON.stringify({ route: 'cron/daily', code: 'storage_remove_failed' }))
    }
  }
}

/**
 * Daily cleanup (service role): end expired leases; delete takes of submitted practices that were not the
 * selected one after UNSELECTED_TAKE_TTL_DAYS; delete orphan recordings after ORPHAN_FILE_TTL_HOURS.
 * Takes go through two stages: marked pending first (hidden from the app, under the lock reselect takes), then
 * completed only once the file is really gone, so a failed Storage removal is retried on the next run.
 * The selected take and the takes of unsubmitted practices are never touched. `users` limits the run (tests).
 */
export async function runCleanup(admin: SupabaseClient, now = new Date(), users?: string[]) {
  const p_users = users ?? null
  const leasesExpired: number = must(await admin.rpc('cron_expire_leases', { p_users }))

  const takeBefore = new Date(now.getTime() - RULES.UNSELECTED_TAKE_TTL_DAYS * 24 * HOUR_MS).toISOString()
  const takes: string[] = must(await admin.rpc('cron_take_unselected', { p_before: takeBefore, p_users })) ?? []
  await removeObjects(admin, takes)
  const takesDeleted: number = takes.length ? must(await admin.rpc('cron_confirm_takes_deleted', { p_paths: takes })) : 0

  const orphanBefore = new Date(now.getTime() - RULES.ORPHAN_FILE_TTL_HOURS * HOUR_MS).toISOString()
  const orphans: string[] = must(await admin.rpc('cron_orphans', { p_before: orphanBefore, p_users })) ?? []
  await removeObjects(admin, orphans)
  // Whatever is still listed after the removal failed and is picked up again next run.
  const left: string[] = orphans.length ? must(await admin.rpc('cron_orphans', { p_before: orphanBefore, p_users })) ?? [] : []
  const stillThere = new Set(left)

  return { leasesExpired, takesDeleted, takesPending: takes.length - takesDeleted,
    orphansDeleted: orphans.filter((o) => !stillThere.has(o)).length, orphansFailed: orphans.filter((o) => stillThere.has(o)).length }
}
