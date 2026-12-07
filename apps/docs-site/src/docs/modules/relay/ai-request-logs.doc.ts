import contentEn from '@/content/en/ai-request-logs.md?raw'
import contentZh from '@/content/zh-CN/ai-request-logs.md?raw'
import { defineDocsPage } from '@/docs/defineDocsPage'

export default defineDocsPage({
  slug: 'ai-request-logs',
  category: { en: 'Relay', 'zh-CN': '转发' },
  title: { en: 'AI request logs', 'zh-CN': 'AI 请求日志' },
  summary: {
    en: 'Find AI requests, inspect execution channels, queue failures and saved content, and understand access and archives.',
    'zh-CN': '查找 AI 请求，调查实际执行渠道、排队失败和已保存正文，了解访问权限和历史归档。',
  },
  tags: ['relay', 'logs', 'audit', 'content safety', 'iam', 'authorization'],
  updatedAt: '2026-12-07',
  content: { en: contentEn, 'zh-CN': contentZh },
})
