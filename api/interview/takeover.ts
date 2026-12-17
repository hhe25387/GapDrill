import { must } from '../../server/http.js'
import { isText, isUuid, postRoute } from '../../server/interview/request.js'

/** Continue this practice on the calling device (spec §11.4). */
export default postRoute('interview/takeover', async (db, { sessionId, deviceId }, res) => {
  if (!isUuid(sessionId) || !isText(deviceId)) return res.status(400).json({ error: 'invalid' })
  return res.status(200).json(must(await db.rpc('interview_takeover', { p_session_id: sessionId, p_device_id: deviceId })))
})
