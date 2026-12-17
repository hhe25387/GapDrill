import { must } from '../../server/http.js'
import { isText, isUuid, postRoute } from '../../server/interview/request.js'

/** Submit one confirmed take; checks in today's interview (idempotent, spec §6.5). */
export default postRoute('interview/submit', async (db, { sessionId, takeNo, deviceId }, res) => {
  if (!isUuid(sessionId) || !Number.isInteger(takeNo) || takeNo < 1 || takeNo > 3 || !isText(deviceId)) return res.status(400).json({ error: 'invalid' })
  return res.status(200).json(must(await db.rpc('interview_submit', { p_session_id: sessionId, p_take_no: takeNo, p_device_id: deviceId })))
})
