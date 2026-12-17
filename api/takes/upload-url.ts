import { extForMime } from '../../shared/interview.js'
import { must } from '../../server/http.js'
import { isUuid, postRoute } from '../../server/interview/request.js'

/**
 * Signed upload URL for one take; the path is chosen here, never by the client (spec §6.4).
 * Any of the caller's unsubmitted sessions qualifies, so last night's offline take still uploads today.
 * A take that is already confirmed gets no URL (signed uploads bypass storage RLS, so this is what
 * keeps a confirmed recording from being replaced); the client goes straight to confirm.
 */
export default postRoute('takes/upload-url', async (db, { sessionId, clientTakeId, mime }, res) => {
  const ext = typeof mime === 'string' ? extForMime(mime) : null
  if (!isUuid(sessionId) || !isUuid(clientTakeId) || !ext) return res.status(400).json({ error: 'invalid' })
  const { session: s } = must(await db.rpc('interview_get', { p_session_id: sessionId }))
  if (s.takes.some((t: { clientTakeId: string }) => t.clientTakeId === clientTakeId.toLowerCase())) {
    return res.status(200).json({ alreadyConfirmed: true })
  }
  if (s.status === 'submitted') return res.status(409).json({ error: 'conflict' })
  const { data: { user } } = await db.auth.getUser()
  if (!user) return res.status(401).json({ error: 'unauthorized' })
  const path = `${user.id}/${sessionId}/${clientTakeId.toLowerCase()}.${ext}`
  const signed = must(await db.storage.from('recordings').createSignedUploadUrl(path, { upsert: true }))
  return res.status(200).json({ path, token: signed!.token })
})
