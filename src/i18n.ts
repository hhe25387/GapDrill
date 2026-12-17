import { ref } from 'vue'

const dict = {
  en: {
    today: 'Today', gre: 'GRE', progress: 'Progress', settings: 'Settings',
    signIn: 'Sign in', signUp: 'Create account', email: 'Email', password: 'Password', signOut: 'Sign out',
    interview: 'Interview', comingSoon: 'Coming soon', materials: 'Materials', extra: 'Extra',
    streak: 'Goal streak', days: 'days', save: 'Save', saved: 'Saved',
    review: 'Review', learn: 'Learn', quiz: 'Quiz', next: 'Next', allDone: "All done for today",
    noData: 'No data yet', offline: 'Offline — changes will sync when you reconnect',
    timezone: 'Time zone', uiLang: 'Interface language', feedbackLang: 'Feedback language',
    resume: 'Resume (plain text)', background: 'Background', targetRoles: 'Target roles (optional)',
    activeDays: 'Active days', goalDays: 'Goal days', thisWeek: 'This week', calendar: 'Calendar',
    learned: 'Words learned', longTerm: 'In long-term review', dueToday: 'Due today',
    newQuizAcc: 'New-word quiz accuracy', reviewAcc: 'Review accuracy',
  },
  zh: {
    today: '今天', gre: 'GRE', progress: '进度', settings: '设置',
    signIn: '登录', signUp: '注册', email: '邮箱', password: '密码', signOut: '退出登录',
    interview: '面试', comingSoon: '即将推出', materials: '素材', extra: '额外',
    streak: '目标连续', days: '天', save: '保存', saved: '已保存',
    review: '复习', learn: '学新词', quiz: '测验', next: '下一个', allDone: '今天的任务完成了',
    noData: '暂无数据', offline: '离线中，联网后会同步',
    timezone: '时区', uiLang: '界面语言', feedbackLang: '点评语言',
    resume: '简历（纯文本）', background: '补充背景', targetRoles: '目标岗位（可选）',
    activeDays: '学习天数', goalDays: '目标完成天数', thisWeek: '本周', calendar: '日历',
    learned: '已学单词', longTerm: '进入长期复习', dueToday: '今天到期',
    newQuizAcc: '新词测验正确率', reviewAcc: '复习正确率',
  },
} as const

export type Lang = keyof typeof dict
export type MessageKey = keyof (typeof dict)['en']

export const locale = ref<Lang>('en')
export const t = (key: MessageKey): string => dict[locale.value][key]
