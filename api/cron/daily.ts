import type { VercelRequest, VercelResponse } from '@vercel/node'
import { timingSafeEqual } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { sendError } from '../../server/http.js'
import { runCleanup } from '../../server/cron/cleanup.js'

const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** Vercel Cron, once a day: Authorization: Bearer CRON_SECRET, then the cleanup with the service role. Logs counts only. */
export function dailyHandler(run: typeof runCleanup = runCleanup) {
  return async (req: VercelRequest, res: VercelResponse) => {
    const started = Date.now()
    const secret = process.env.CRON_SECRET
    const header = req.headers.authorization
    if (!secret || typeof header !== 'string' || !sameSecret(header, `Bearer ${secret}`)) return res.status(401).json({ error: 'unauthorized' })
    try {
      const admin = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
      const counts = await run(admin, new Date())
      console.log(JSON.stringify({ route: 'cron/daily', ...counts, ms: Date.now() - started }))
      return res.status(200).json(counts)
    } catch (e) {
      return sendError(res, 'cron/daily', e, started)
    }
  }
}

export default dailyHandler()
