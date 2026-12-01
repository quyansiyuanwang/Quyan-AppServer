import contentEn from '@/content/en/quyan-cli.md?raw'
import contentZh from '@/content/zh-CN/quyan-cli.md?raw'
import { defineDocsPage } from '@/docs/defineDocsPage'

export default defineDocsPage({
  slug: 'quyan-cli',
  updatedAt: '2026-12-01',
  category: { en: 'Tools', 'zh-CN': '工具' },
  title: { en: 'Quyan CLI', 'zh-CN': 'Quyan CLI' },
  summary: {
    en: 'Sign in with a device code, manage sessions and tokens, configure AI tools, and route models locally.',
    'zh-CN': '使用设备码登录、管理会话和令牌、配置 AI 工具与本地模型路由。',
  },
  tags: ['cli', 'relay', 'models', 'json-endpoints'],
  content: { en: contentEn, 'zh-CN': contentZh },
})
