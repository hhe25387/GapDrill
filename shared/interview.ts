// Interview vocabulary shared by frontend, API and tests (spec §6.10).
// weakness_tags in the database is seeded from the same rows; tests/int/interviewSchema.test.ts pins them equal.

export type Category = 'behavioral' | 'project' | 'concept'
export type Audience = 'tech' | 'design' | 'general'
export type Mode = 'assisted' | 'mock'

export const CATEGORIES: readonly Category[] = ['project', 'behavioral', 'concept']
export const AUDIENCES: readonly Audience[] = ['tech', 'design', 'general']

export const COMPETENCIES = [
  'teamwork', 'conflict', 'leadership', 'ownership', 'failure_learning', 'strengths_self',
  'motivation', 'tradeoff', 'design_rationale', 'tech_explain', 'user_empathy', 'audience_adaptation',
] as const
export type Competency = (typeof COMPETENCIES)[number]

const ALL: Category[] = ['behavioral', 'project', 'concept']
const STORY: Category[] = ['behavioral', 'project']
const TECH: Category[] = ['project', 'concept']

export const WEAKNESS_TAGS: { code: string; nameZh: string; nameEn: string; appliesTo: Category[] }[] = [
  { code: 'no_conclusion_first', nameZh: '没有结论先行', nameEn: 'No conclusion first', appliesTo: ALL },
  { code: 'off_topic', nameZh: '偏离问题', nameEn: 'Off topic', appliesTo: ALL },
  { code: 'weak_structure', nameZh: '结构混乱（跳跃、重复）', nameEn: 'Weak structure', appliesTo: ALL },
  { code: 'no_closing', nameZh: '结尾没有收束', nameEn: 'No closing', appliesTo: ALL },
  { code: 'limited_vocabulary', nameZh: '用词单一或不准确', nameEn: 'Limited vocabulary', appliesTo: ALL },
  { code: 'vague_no_example', nameZh: '缺少具体例子', nameEn: 'Vague, no example', appliesTo: STORY },
  { code: 'unclear_ownership', nameZh: '个人贡献不清楚', nameEn: 'Unclear ownership', appliesTo: STORY },
  { code: 'missing_result', nameZh: '缺少结果或收获', nameEn: 'Missing result', appliesTo: STORY },
  { code: 'jargon_mismatch', nameZh: '术语和听众不匹配', nameEn: 'Jargon mismatch', appliesTo: TECH },
  { code: 'shallow_explanation', nameZh: '解释停留在表面', nameEn: 'Shallow explanation', appliesTo: TECH },
  { code: 'missing_tradeoff', nameZh: '没有说明取舍', nameEn: 'Missing trade-off', appliesTo: TECH },
]

export function applicableTags(category: Category): string[] {
  return WEAKNESS_TAGS.filter((t) => t.appliesTo.includes(category)).map((t) => t.code)
}

export type PrepCard = {
  focus: string
  structure: string[]
  keywords: { term: string; meaning: string }[]
  patterns: string[]
  /**
   * Memories to think about for this question, copied when the card was made: a later edit or a disabled item
   * does not change a card already shown. `why` question: the question was based on it; related: shares its words.
   */
  materials: PrepMaterial[]
  /** Why this card looks the way it does, from stored data only (never AI text). Absent on older cards. */
  basis?: { weakness?: { tag: string; nameZh: string; count: number; window: number } | null; plain?: boolean }
}
export type PrepMaterial = { id: string; title: string; kind: 'experience' | 'idea'; summary?: string;
  origin?: 'note' | 'profile' | 'answer'; needsReview?: boolean; why?: 'question' | 'related' }

// Same table as interview_ext_for_mime() in supabase/migrations/0010_interview_rpc.sql.
const EXT: Record<string, string> = {
  'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/wav': 'wav',
}

/** File extension for a recording mime type (parameters after ';' ignored); null when not allowed. */
export function extForMime(mime: string): string | null {
  return EXT[mime.split(';')[0].trim().toLowerCase()] ?? null
}

// ---------- evaluation (Plan 2b) ----------
export type EvaluationStatus = 'pending' | 'processing' | 'valid' | 'invalid' | 'error' | 'insufficient' | 'abandoned'
export type CoachingStatus = 'pending' | 'processing' | 'valid' | 'invalid' | 'error' | 'abandoned'
export type ScoreDimension = 'relevance' | 'structure' | 'specificity' | 'language'
export type Advice = { quote: string; start: number; end: number; problem: string; fix: string }
/** A word or phrase to learn, tied to where it was said. AI suggestions: never the speaker's experience. `id` is set when saved and does not change. */
export type VocabularyItem = { id: string; source: string; start: number; end: number; suggestion: string; note: string }
/** complete: every candidate passed, and none is a normal result. partial: some were dropped. unavailable: none could be used. */
export type VocabularyStatus = 'complete' | 'partial' | 'unavailable'
export type VocabularyResult = { status: VocabularyStatus; items: VocabularyItem[] }

/** evaluation_get() payload (supabase/migrations/0013_evaluation.sql). */
export type EvaluationView = {
  id: string
  sessionId: string
  status: EvaluationStatus
  errorCode: string | null
  userMessage: string | null
  attempts: number
  manualRetries: number
  scores: Record<ScoreDimension, number> | null
  overall: number | null
  quotes: Record<ScoreDimension, { text: string; start: number; end: number }> | null
  weaknesses: { tag: string; nameZh: string; evidence: string }[]
  takeNo: number | null
  transcript: string | null
  coachingStatus: CoachingStatus
  coachErrorCode: string | null
  coachAttempts: number
  advice: Advice[] | null
  /** Notes the advice used, as recorded in memory_uses (titles as they were then). Absent before 0025. */
  memoryUsed?: { title: string; kind: string }[]
  /** null or absent: an older answer, which has no vocabulary. */
  vocabulary?: VocabularyResult | null
  createdAt: string
  /** Set when a step was not run: someone holds it, the budget is used up, it needs the user, or it is done. */
  reason?: 'held' | 'budget' | 'needs_user' | 'final'
}
