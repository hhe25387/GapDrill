import { must } from '../../server/http.js'
import { isUuid, postRoute } from '../../server/interview/request.js'

export default postRoute('interview/mode', async (db, { sessionId, mode }, res) => {
  if (!isUuid(sessionId) || (mode !== 'assisted' && mode !== 'mock')) return res.status(400).json({ error: 'invalid' })
  return res.status(200).json(must(await db.rpc('interview_set_mode', { p_session_id: sessionId, p_mode: mode })))
})
