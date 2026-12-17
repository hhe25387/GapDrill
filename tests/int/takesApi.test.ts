import { randomUUID } from 'node:crypto'
import uploadUrl from '../../api/takes/upload-url'
import confirm from '../../api/takes/confirm'
import takeover from '../../api/interview/takeover'
import submit from '../../api/interview/submit'
import { questionHandler } from '../../api/interview/question'
import { fakeLlm } from '../../server/ai/fake'
import { callApi, closeSql, createUser, sql } from './helpers'

afterAll(closeSql)

async function practice() {
  const u = await createUser()
  const { body } = await callApi(questionHandler(() => fakeLlm()), u.client)
  return { ...u, sessionId: body.session.id as string }
}
type P = Awaited<ReturnType<typeof practice>>

/** The client flow: signed upload URL → upload → confirm. */
async function record(u: P, deviceId = 'dev-a', mime = 'audio/webm') {
  const clientTakeId = randomUUID()
  const url = await callApi(uploadUrl, u.client, { sessionId: u.sessionId, clientTakeId, mime })
  expect(url.status).toBe(200)
  const up = await u.client.storage.from('recordings').uploadToSignedUrl(url.body.path, url.body.token,
    new Blob([new Uint8Array(1024)], { type: mime }), { contentType: mime })
  expect(up.error).toBeNull()
  const body = { sessionId: u.sessionId, clientTakeId, deviceId, durationS: 9.5, mime }
  return { body, res: await callApi(confirm, u.client, body) }
}

test('upload → confirm → lost-response replay → submit → replay', async () => {
  const u = await practice()
  const { body, res } = await record(u)
  expect(res).toEqual({ status: 200, body: expect.objectContaining({ takeNo: 1, clientTakeId: body.clientTakeId, durationS: 9.5 }) })
  expect((await callApi(confirm, u.client, body)).body.takeNo).toBe(1)

  const s1 = await callApi(submit, u.client, { sessionId: u.sessionId, takeNo: 1, deviceId: 'dev-a' })
  expect(s1).toEqual({ status: 200, body: expect.objectContaining({ replay: false, creditedDay: expect.any(String) }) })
  const s2 = await callApi(submit, u.client, { sessionId: u.sessionId, takeNo: 1, deviceId: 'dev-a' })
  expect(s2.body).toEqual({ ...s1.body, replay: true })
  expect(await sql(`select count(*)::int n from interview_evaluations where user_id = $1`, [u.userId])).toEqual([{ n: 1 }])
})

test('another device gets 423 until it takes over', async () => {
  const u = await practice()
  await record(u)
  expect((await record(u, 'dev-b')).res).toEqual({ status: 423, body: { error: 'other_device' } })
  expect((await callApi(takeover, u.client, { sessionId: u.sessionId, deviceId: 'dev-b' })).status).toBe(200)
  expect((await record(u, 'dev-b')).res.body.takeNo).toBe(2)
  expect((await callApi(submit, u.client, { sessionId: u.sessionId, takeNo: 1, deviceId: 'dev-a' })).status).toBe(423)
})

test('a fourth take is a take_limit conflict', async () => {
  const u = await practice()
  for (let i = 0; i < 3; i++) await record(u)
  expect((await record(u)).res).toEqual({ status: 409, body: { error: 'take_limit' } })
})

test('other users and bad input', async () => {
  const u = await practice()
  const b = await createUser()
  expect((await callApi(uploadUrl, b.client, { sessionId: u.sessionId, clientTakeId: randomUUID(), mime: 'audio/webm' })).status).toBe(404)
  expect((await callApi(uploadUrl, u.client, { sessionId: u.sessionId, clientTakeId: randomUUID(), mime: 'video/mp4' })).status).toBe(400)
  expect((await callApi(uploadUrl, u.client, { sessionId: u.sessionId, clientTakeId: 'not-a-uuid', mime: 'audio/webm' })).status).toBe(400)
  expect((await callApi(submit, b.client, { sessionId: u.sessionId, takeNo: 1, deviceId: 'x' })).status).toBe(404)
  expect((await callApi(confirm, null, {})).status).toBe(401)
})

test('playback: the owner gets a working signed URL; another user gets none', async () => {
  const u = await practice()
  const { body } = await record(u)
  const [{ storage_path }] = await sql<{ storage_path: string }>(`select storage_path from interview_takes where client_take_id = $1`, [body.clientTakeId])
  const signed = await u.client.storage.from('recordings').createSignedUrl(storage_path, 3600)
  expect(signed.error).toBeNull()
  const bytes = await (await fetch(signed.data!.signedUrl)).arrayBuffer()
  expect(bytes.byteLength).toBe(1024)
  const b = await createUser()
  expect((await b.client.storage.from('recordings').createSignedUrl(storage_path, 3600)).data).toBeNull()
})

describe('checkpoint B fixes', () => {
  test.each(['audio/webm;codecs=opus', 'audio/mp4'])('upload and confirm through the signed URL with %s', async (mime) => {
    const u = await practice()
    const { res } = await record(u, 'dev-a', mime)
    expect(res.status).toBe(200)
  })

  test('a confirmed take gets no new upload URL, so it cannot be overwritten', async () => {
    const u = await practice()
    const { body } = await record(u)
    const again = await callApi(uploadUrl, u.client, { sessionId: u.sessionId, clientTakeId: body.clientTakeId, mime: 'audio/webm' })
    expect(again).toEqual({ status: 200, body: { alreadyConfirmed: true } })
    // The lost-confirm retry still goes through.
    expect((await callApi(confirm, u.client, body)).body.takeNo).toBe(1)
  })

  test('an earlier day\'s session with no confirmed take still accepts its offline recording', async () => {
    const u = await practice()
    await sql(`update daily_log set day = day - 1 where user_id = $1`, [u.userId])
    await sql(`update interview_sessions set day = day - 1 where id = $1`, [u.sessionId])
    const { res } = await record(u)
    expect(res.body.takeNo).toBe(1)
    const today = await u.client.rpc('interview_today')
    expect(today.data.pendingEarlier).toMatchObject({ id: u.sessionId })
  })

  test('user errors are 400, not 500', async () => {
    const u = await practice()
    expect((await callApi(submit, u.client, { sessionId: u.sessionId, takeNo: 99999999999, deviceId: 'd' })).status).toBe(400)
    const modeHandler = (await import('../../api/interview/mode')).default
    expect((await callApi(modeHandler, u.client, { sessionId: 'nope', mode: 'mock' })).status).toBe(400)
  })
})
