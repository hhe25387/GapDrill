import { questionHandler } from '../../api/interview/question'
import { swapHandler } from '../../api/interview/swap'
import modeHandler from '../../api/interview/mode'
import { fakeLlm } from '../../server/ai/fake'
import { AiError } from '../../server/ai/errors'
import { callApi, closeSql, createUser, sql } from './helpers'

afterAll(closeSql)
vi.mock('../../server/ai/retry', async (orig) => {
  const m = await orig<typeof import('../../server/ai/retry')>()
  return { runStep: (a: any, o: any = {}) => m.runStep(a, { ...o, sleep: async () => {} }) }
})

const q = (text: string, topic = 'course project redesign') => ({
  text, competency: 'design_rationale', topic, memory_id: '',
  prep_card: { focus: 'f', structure: ['a'], patterns: ['x', 'y'] },
})

test('first call creates today\'s practice; later calls return it without the AI', async () => {
  const u = await createUser()
  const first = await callApi(questionHandler(() => fakeLlm({ 'question.v4': [q('Walk me through your favourite project, please.')] })), u.client)
  expect(first.status).toBe(200)
  expect(first.body.session).toMatchObject({ question: { text: 'Walk me through your favourite project, please.', category: 'project' }, mode: 'assisted' })
  const empty = fakeLlm()
  empty.generate = async () => { throw new Error('must not be called') }
  const again = await callApi(questionHandler(() => empty), u.client)
  expect(again.body.session.id).toBe(first.body.session.id)
})

test('an auth error from the AI creates no session', async () => {
  const u = await createUser()
  const r = await callApi(questionHandler(() => fakeLlm({ 'question.v4': [new AiError('auth')] })), u.client)
  expect(r).toEqual({ status: 502, body: { error: 'auth', message: 'AI 配置有误，请检查密钥' } })
  expect(await sql(`select id from interview_sessions where user_id = $1`, [u.userId])).toEqual([])
})

test('without a token → 401', async () => {
  expect((await callApi(questionHandler(() => fakeLlm()), null)).status).toBe(401)
})

test('a failed swap keeps the swap; a successful one uses it', async () => {
  const u = await createUser()
  const { body } = await callApi(questionHandler(() => fakeLlm()), u.client)
  const id = body.session.id
  const failing = fakeLlm({ 'question.v4': [new AiError('transient'), new AiError('transient'), new AiError('transient')] })
  const bad = await callApi(swapHandler(() => failing), u.client, { sessionId: id })
  expect(bad.status).toBe(503)
  expect(failing.calls).toBe(3)
  expect(await sql(`select swap_used from interview_sessions where id = $1`, [id])).toEqual([{ swap_used: false }])

  const ok = await callApi(swapHandler(() => fakeLlm({ 'question.v4': [q('A completely different question for the swap.', 'other topic')] })), u.client, { sessionId: id })
  expect(ok.status).toBe(200)
  expect(ok.body.session).toMatchObject({ swapUsed: true, question: { text: 'A completely different question for the swap.' } })
  expect((await callApi(swapHandler(() => fakeLlm()), u.client, { sessionId: id })).status).toBe(409)
})

test('mode endpoint maps RPC errors', async () => {
  const u = await createUser()
  const { body } = await callApi(questionHandler(() => fakeLlm()), u.client)
  expect((await callApi(modeHandler, u.client, { sessionId: body.session.id, mode: 'mock' })).body.session.mode).toBe('mock')
  expect((await callApi(modeHandler, u.client, { sessionId: body.session.id, mode: 'loud' })).status).toBe(400)
  const other = await createUser()
  expect((await callApi(modeHandler, other.client, { sessionId: body.session.id, mode: 'mock' })).status).toBe(404)
})
