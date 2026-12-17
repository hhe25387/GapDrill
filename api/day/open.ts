import type { VercelRequest, VercelResponse } from '@vercel/node'
import { userClientFromRequest, isAuthError } from '../../server/auth.js'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' })
  const client = userClientFromRequest(req)
  if (!client) return res.status(401).json({ error: 'unauthorized' })

  const { data, error } = await client.rpc('open_day')
  if (error) return isAuthError(error)
    ? res.status(401).json({ error: 'unauthorized' })
    : res.status(500).json({ error: 'open_day_failed' })
  return res.status(200).json({
    day: data.day,
    goals: { interview: data.goal_interview, greNew: data.goal_gre_new, cards: data.goal_cards ?? 0 },
    done: { interview: data.interview_done, gre: data.gre_done, material: data.material_activity },
    cardsDone: data.cards_done,
    dueAtOpen: data.due_at_open ?? 0,
  })
}
