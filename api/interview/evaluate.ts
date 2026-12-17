import { getLlm, type Llm } from '../../server/ai/index.js'
import { getTranscriber, type Transcriber } from '../../server/ai/transcriber.js'
import { runEvaluation } from '../../server/interview/evaluate.js'
import { isUuid, postRoute } from '../../server/interview/request.js'

/**
 * Runs the evaluate step. AI failures come back as 200 with the stored error status: the error belongs to
 * the evaluation, not to this call. `auto` is set only by the client's resume on app open.
 */
export function evaluateHandler(llm: () => Llm = getLlm, transcriber: () => Transcriber = getTranscriber) {
  return postRoute('interview/evaluate', async (db, { evaluationId, auto }, res) => {
    if (!isUuid(evaluationId)) return res.status(400).json({ error: 'invalid' })
    return res.status(200).json(await runEvaluation(db, llm(), transcriber(), evaluationId, { auto: auto === true }))
  })
}

export default evaluateHandler()
