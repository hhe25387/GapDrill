import { RULES } from '../../shared/rules.js'
import { must } from '../../server/http.js'
import { isUuid, postRoute } from '../../server/interview/request.js'

/**
 * The short evaluation actions share one function: the Hobby plan deploys at most 12 (tests/unit/timeBudget.test.ts).
 * status (default): reads the evaluation and ends an expired lease.
 * retry: the user's retry button for one step; the client then calls that step.
 * abandon: "结束这次评价" ends a failed step for good. No scores, no schedule change.
 * reselect: after "这段录音无法识别", evaluate another confirmed take of the same practice (no second check-in).
 */
export default postRoute('interview/evaluation', async (db, { action = 'status', evaluationId, step, sessionId, takeNo }, res) => {
  const invalid = () => res.status(400).json({ error: 'invalid' })
  const isStep = step === 'evaluate' || step === 'coach'
  switch (action) {
    case 'status':
      if (!isUuid(evaluationId)) return invalid()
      return res.status(200).json(must(await db.rpc('evaluation_get', { p_evaluation_id: evaluationId })))
    case 'retry':
      if (!isUuid(evaluationId) || !isStep) return invalid()
      return res.status(200).json(must(await db.rpc(step === 'evaluate' ? 'evaluation_retry' : 'coach_retry', { p_evaluation_id: evaluationId })))
    case 'abandon':
      if (!isUuid(evaluationId) || !isStep) return invalid()
      return res.status(200).json(must(await db.rpc('evaluation_abandon', { p_evaluation_id: evaluationId, p_step: step })))
    case 'reselect':
      if (!isUuid(sessionId) || !Number.isInteger(takeNo) || takeNo < 1 || takeNo > RULES.MAX_TAKES) return invalid()
      return res.status(200).json(must(await db.rpc('interview_reselect_take', { p_session_id: sessionId, p_take_no: takeNo })))
    default:
      return invalid()
  }
})
