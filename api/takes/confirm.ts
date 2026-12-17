import { must } from '../../server/http.js'
import { isText, isUuid, postRoute } from '../../server/interview/request.js'

export default postRoute('takes/confirm', async (db, { sessionId, clientTakeId, deviceId, durationS, mime }, res) => {
  if (!isUuid(sessionId) || !isUuid(clientTakeId) || !isText(deviceId) || typeof durationS !== 'number' || !isText(mime, 100)) {
    return res.status(400).json({ error: 'invalid' })
  }
  return res.status(200).json(must(await db.rpc('interview_confirm_take', {
    p_session_id: sessionId, p_client_take_id: clientTakeId, p_device_id: deviceId, p_duration_s: durationS, p_mime: mime,
  })))
})
