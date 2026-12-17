import type { Llm, LlmRequest, LlmResult } from './types.js'

/** The n-th run of 5 words of the <transcript> block in a prompt (exact text, so quote checks pass). */
function quoteFrom(prompt: string): (n: number) => string {
  const words = (prompt.match(/<transcript>\n([\s\S]*?)\n<\/transcript>/)?.[1] ?? '').split(/\s+/).filter(Boolean)
  return (n) => words.slice(n * 5, n * 5 + 5).join(' ')
}

// Deterministic default outputs per schema name (local dev, e2e). Invented content only.
// A function default builds its output from the request (e.g. the tags the prompt lists).
const DEFAULTS: Record<string, unknown | ((req: LlmRequest<unknown>) => unknown)> = {
  // Bases the question on the first offered story, so the memory flow can be tested end to end.
  'question.v4': (req: LlmRequest<unknown>) => ({
    text: 'Walk me through a course project where you had to change the design after user feedback. What did you change and why?',
    competency: 'design_rationale',
    topic: 'course project redesign',
    memory_id: /^\[(m\d+)\] (?:EXPERIENCE|PLAN)/m.exec(req.prompt)?.[1] ?? '',
    prep_card: {
      focus: 'Whether you can explain a design decision and the evidence behind it.',
      structure: ['One-line answer: what changed', 'Context and the feedback you got', 'What you did', 'Result and what you learned'],
      patterns: ['The key change was … because …', 'What I took away from this is …'],
    },
  }),
  // One experience from the first sentence of the source; keywords are its longer words.
  'memory.v2': (req: LlmRequest<unknown>) => {
    const body = req.prompt.match(/<source>\n([\s\S]*?)\n<\/source>/)?.[1] ?? ''
    const first = body.split(/(?<=[.!?。！？])\s*/)[0].slice(0, 300)
    const keywords = [...new Set((body.toLowerCase().match(/[a-z]{5,}/g) ?? []))].slice(0, 8)
    return { items: first ? [{ kind: 'experience', title: first.slice(0, 50), summary: first, keywords, match_id: '', uncertain: false }] : [] }
  },
  // Quotes are copied from the transcript in the prompt, so the defaults validate for any answer.
  'scoring.v1': (req: LlmRequest<unknown>) => {
    const q = quoteFrom(req.prompt)
    return {
      scores: { relevance: { score: 4, quote: q(0) }, structure: { score: 3, quote: q(1) },
        specificity: { score: 4, quote: q(2) }, language: { score: 4, quote: q(0) } },
      weaknesses: [...req.prompt.matchAll(/^- (\w+) \(/gm)].map(([, tag]) => tag === 'no_conclusion_first'
        ? { tag, state: 'present', evidence: q(0) }
        : { tag, state: 'not_found', evidence: '' }),
    }
  },
  'advice.v5': (req: LlmRequest<unknown>) => {
    const q = quoteFrom(req.prompt)
    return { advice: [
      { quote: q(0), problem: '开头在讲背景，没有先给结论。', fix: '第一句先说结果，例如 "The short answer is …"。' },
      { quote: q(1), problem: '说了做什么，但没说做了哪个关键决定。', fix: '可以补充你做的一个取舍，以及为什么。' },
    ], vocabulary: [{ source: q(0), anchor: '', suggestion: 'improved the result', note: '说法更准确。' }],
      // Uses every note offered, so the memory flow can be tested end to end.
      memory_ids: [...req.prompt.matchAll(/^\[(n\d+)\]/gm)].map((m) => m[1]) }
  },
}

type Scripted = unknown | Error | { delayMs: number }

/** Fake provider: scripted outputs per schema name (queue), else the default above. */
export function fakeLlm(script: Record<string, Scripted[]> = {}): Llm & { calls: number; requests: LlmRequest<unknown>[] } {
  const llm = {
    calls: 0,
    requests: [] as LlmRequest<unknown>[],
    async generate<T>(req: LlmRequest<T>): Promise<LlmResult<T>> {
      llm.calls++
      llm.requests.push(req as LlmRequest<unknown>)
      let next = script[req.schemaName]?.shift()
      while (next && typeof next === 'object' && 'delayMs' in (next as object) && Object.keys(next as object).length === 1) {
        await new Promise((r) => setTimeout(r, (next as { delayMs: number }).delayMs))
        next = script[req.schemaName]?.shift()
      }
      if (next instanceof Error) throw next
      const fallback = DEFAULTS[req.schemaName]
      // A scripted function builds its output from the request, like a default.
      const data = typeof next === 'function' ? next(req as LlmRequest<unknown>)
        : next ?? (typeof fallback === 'function' ? fallback(req as LlmRequest<unknown>) : fallback)
      if (data === undefined) throw new Error(`fakeLlm: no output for ${req.schemaName}`)
      return { data: req.schema.parse(data), modelId: 'fake', usage: { inputTokens: 0, outputTokens: 0 } }
    },
  }
  return llm
}
