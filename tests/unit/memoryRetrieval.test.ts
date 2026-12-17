import { readFileSync } from 'node:fs'
import { related, type MemoryItem } from '../../shared/memory'

// Measures the keyword retrieval against labelled cases (eval/memory/retrieval.json). The labels are the correct
// answers; misses and wrong matches the method makes today are listed in knownLimits, so a change shows up here.
type Case = { id: string; text: string; relevant: string[] }
const data = JSON.parse(readFileSync('eval/memory/retrieval.json', 'utf8')) as { items: { id: string; title: string; keywords: string[] }[]; cases: Case[]; knownLimits?: Record<string, string> }
const items: MemoryItem[] = data.items.map((i) => ({ ...i, kind: 'experience', summary: '', facts: [], status: 'active', reviewReason: null, origin: 'note',
  editedAt: null, createdAt: '', updatedAt: '2026-11-19T00:00:00Z' }))
const found = (c: Case) => related(items, c.text, 3).map((i) => i.id)

test('precision and recall of the keyword retrieval, and which cases it gets wrong', () => {
  let tp = 0, fp = 0, fn = 0
  const wrong: Record<string, { found: string[]; relevant: string[] }> = {}
  for (const c of data.cases) {
    const f = found(c)
    const hit = f.filter((x) => c.relevant.includes(x)).length
    tp += hit; fp += f.length - hit; fn += c.relevant.length - hit
    if (f.length !== hit || hit !== c.relevant.length) wrong[c.id] = { found: f, relevant: c.relevant }
  }
  const precision = tp / (tp + fp || 1), recall = tp / (tp + fn || 1)
  console.log(JSON.stringify({ cases: data.cases.length, tp, fp, fn, precision: +precision.toFixed(2), recall: +recall.toFixed(2), wrong }, null, 1))
  expect(Object.keys(wrong).sort()).toEqual(Object.keys(data.knownLimits ?? {}).sort())
})
