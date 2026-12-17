import { AiError, getLlm, type Llm } from '../../server/ai/index.js'
import { fakeLlm } from '../../server/ai/fake.js'
import { must } from '../../server/http.js'
import { runCoach } from '../../server/interview/coach.js'
import { processPending, processSource } from '../../server/memory/process.js'
import { isUuid, postRoute } from '../../server/interview/request.js'
import { ADVICE_PROMPT_VERSION } from '../../server/prompts/advice.v5.js'

/**
 * Two AI steps share this function: the Hobby plan deploys at most 12 (tests/unit/timeBudget.test.ts).
 * advice (default): the advice step for a valid evaluation (409 otherwise). AI failures come back as 200 with the stored status.
 * memory: extracts memory from one source (sourceId), or from every source waiting. Failures are stored on the source.
 */
export function coachHandler(llm: () => Llm = getLlm, failFirstForEmailPrefix?: string) {
  return postRoute('interview/coach', async (db, { action = 'advice', evaluationId, auto, sourceId }, res) => {
    if (action === 'memory') {
      if (sourceId !== undefined && !isUuid(sourceId)) return res.status(400).json({ error: 'invalid' })
      return res.status(200).json({ sources: sourceId ? [await processSource(db, llm(), sourceId)] : await processPending(db, llm()) })
    }
    if (action !== 'advice' || !isUuid(evaluationId)) return res.status(400).json({ error: 'invalid' })
    let model = llm()
    // E2E only (fake provider): the first advice attempt fails for these accounts, to test the regenerate button.
    if (failFirstForEmailPrefix) {
      const { data: { user } } = await db.auth.getUser()
      const v = must(await db.rpc('evaluation_get', { p_evaluation_id: evaluationId }))
      if (user?.email?.startsWith(failFirstForEmailPrefix) && v.coachAttempts === 0) model = fakeLlm({ [ADVICE_PROMPT_VERSION]: [new AiError('quota')] })
    }
    return res.status(200).json(await runCoach(db, model, evaluationId, { auto: auto === true }))
  })
}

export default coachHandler(getLlm, process.env.LLM_PROVIDER === 'fake' ? process.env.FAKE_FAIL_ADVICE_EMAIL_PREFIX || undefined : undefined)
