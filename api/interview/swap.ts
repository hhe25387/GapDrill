import { getLlm, type Llm } from '../../server/ai/index.js'
import { must } from '../../server/http.js'
import { generateQuestion } from '../../server/interview/generate.js'
import { readMemory, recordUses } from '../../server/memory/use.js'
import { isUuid, postRoute } from '../../server/interview/request.js'
import { planNew, type Context } from '../../server/scheduling/selectQuestion.js'

/** Swap today's question. The new question is generated first, so a failed generation never uses up the swap. */
export function swapHandler(llm: () => Llm = getLlm) {
  return postRoute('interview/swap', async (db, { sessionId }, res) => {
    if (!isUuid(sessionId)) return res.status(400).json({ error: 'invalid' })
    const { session } = must(await db.rpc('interview_today'))
    if (!session || session.id !== sessionId) return res.status(404).json({ error: 'not_found' })
    if (session.swapUsed || session.status === 'submitted' || session.takes.length) return res.status(409).json({ error: 'conflict' })
    const ctx: Context = must(await db.rpc('interview_context'))
    // "换个经历": the new question avoids the memory the current one was based on.
    const exclude = ((session.prepCard?.materials ?? []) as { id: string; why?: string }[]).filter((m) => m.why === 'question').map((m) => m.id)
    const g = await generateQuestion(llm(), ctx, planNew(ctx), {}, await readMemory(db, 'question'), { exclude })
    const out = must(await db.rpc('interview_swap', { p_session_id: sessionId, p_question: g.question, p_prep_card: g.prepCard }))
    await recordUses(db, out.session, g)
    return res.status(200).json(out)
  })
}

export default swapHandler()
