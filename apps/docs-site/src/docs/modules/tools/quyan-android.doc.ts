import contentEn from '@/content/en/quyan-android.md?raw'
import contentZh from '@/content/zh-CN/quyan-android.md?raw'
import { defineDocsPage } from '@/docs/defineDocsPage'

export default defineDocsPage({
  slug: 'quyan-android',
  updatedAt: '2026-12-05',
  category: { en: 'Tools', 'zh-CN': '工具' },
  title: { en: 'Quyan Android', 'zh-CN': 'Quyan Android' },
  summary: {
    en: 'Sign in with PKCE or a device code, review Relay usage, and manage tokens with a revocable device session.',
    'zh-CN': '使用 PKCE 或设备码登录，查看 Relay 用量并管理令牌；登录会话可独立撤销。',
  },
  tags: ['android', 'client', 'relay', 'oauth', 'device-code'],
  content: { en: contentEn, 'zh-CN': contentZh },
})
