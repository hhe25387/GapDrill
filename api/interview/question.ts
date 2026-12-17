import { getLlm, type Llm } from '../../server/ai/index.js'
import { must } from '../../server/http.js'
import { generateQuestion } from '../../server/interview/generate.js'
import { readMemory, recordUses } from '../../server/memory/use.js'
import { postRoute } from '../../server/interview/request.js'
import { planToday, type Context } from '../../server/scheduling/selectQuestion.js'

/** Today's practice: returned as-is if it exists, otherwise a due repeat or a generated question (idempotent per day). */
export function questionHandler(llm: () => Llm = getLlm) {
  return postRoute('interview/question', async (db, _body, res) => {
    const today = must(await db.rpc('interview_today'))
    if (today.session) return res.status(200).json(today)
    const ctx: Context = must(await db.rpc('interview_context'))
    const plan = planToday(ctx)
    if (plan.kind === 'repeat') {
      return res.status(200).json(must(await db.rpc('interview_create', { p_question: null, p_prep_card: null, p_repeat_question_id: plan.questionId })))
    }
    const g = await generateQuestion(llm(), ctx, plan, {}, await readMemory(db, 'question'))
    const out = must(await db.rpc('interview_create', { p_question: g.question, p_prep_card: g.prepCard }))
    await recordUses(db, out.session, g)
    return res.status(200).json(out)
  })
}

export default questionHandler()
