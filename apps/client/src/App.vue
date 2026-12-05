<template>
  <main class="page">
    <header class="brand">
      <div class="brand-mark">Q</div>
      <div>
        <p class="eyebrow">Quyan account</p>
        <h1>Quyan</h1>
      </div>
    </header>

    <section v-if="loading" class="loading">正在检查登录状态…</section>

    <template v-else-if="!auth.signedIn">
      <section class="hero">
        <span class="pill">Android + desktop</span>
        <h2>把 Relay，放进你的口袋。</h2>
        <p>在手机上查看余额、管理 Relay Token，并安全地查看渠道与用量。</p>
        <div class="hero-actions">
          <button class="primary" :disabled="busy" @click="startPkce">在当前浏览器登录</button>
          <button class="secondary" :disabled="busy" @click="startDevice">使用设备码登录</button>
        </div>
      </section>

      <section v-if="device" class="card stack">
        <div class="row">
          <h3>设备码授权</h3>
          <span class="pill">10 分钟内有效</span>
        </div>
        <p class="muted">在另一台设备打开验证地址，输入下面的代码并确认授权。</p>
        <span class="code">{{ device.userCode }}</span>
        <button class="secondary" @click="openDevicePage">打开验证页面</button>
        <button class="danger" :disabled="busy" @click="cancelDevice">取消登录</button>
      </section>

      <div v-if="error" class="alert">{{ error }}</div>
    </template>

    <template v-else>
      <section class="hero">
        <p class="eyebrow">欢迎回来</p>
        <h2>{{ auth.username || 'Quyan 用户' }}</h2>
        <p>你的账户已通过独立设备会话安全连接。</p>
      </section>

      <section class="card">
        <div class="row">
          <h3>账户概览</h3>
          <button class="secondary" @click="loadOverview">刷新</button>
        </div>
        <div v-if="overview">
          <p class="amount">{{ formatNumber(overview.balance) }}</p>
          <p class="muted">
            可用曲 · 已使用 {{ formatNumber(overview.used) }} / {{ formatNumber(overview.total) }}
          </p>
        </div>
        <p v-else class="muted">{{ overviewError || '正在读取账户…' }}</p>
      </section>

      <section class="card">
        <div class="row">
          <h3>Relay Token</h3>
          <span class="pill">{{ tokens.length }} 个</span>
        </div>
        <div v-if="tokens.length" class="list">
          <div v-for="token in tokens" :key="token.id" class="list-item">
            <div>
              <strong>{{ token.name || '未命名令牌' }}</strong>
              <p class="muted">{{ token.allowedModels || '自动路由' }}</p>
            </div>
            <span class="pill">{{ token.status === 1 ? '启用' : '停用' }}</span>
          </div>
        </div>
        <p v-else class="muted">{{ relayError || '还没有 Relay Token。' }}</p>
        <button class="secondary" style="margin-top: 14px" :disabled="busy" @click="createToken">
          创建令牌
        </button>
      </section>

      <section class="card">
        <h3>设备会话</h3>
        <p class="muted">Android 与 CLI 使用独立会话；可在网站「已登录设备」撤销。</p>
        <button class="danger" :disabled="busy" @click="signOut">退出当前设备</button>
      </section>
    </template>

    <nav v-if="auth.signedIn" class="bottom-nav" aria-label="主导航">
      <button class="nav-button active">账户</button>
      <button class="nav-button" @click="loadRelay">Relay</button>
      <button class="nav-button" @click="loadOverview">用量</button>
      <button class="nav-button" @click="signOut">退出</button>
    </nav>
  </main>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, reactive, ref } from 'vue'
import { accountService, authService, relayService } from '@/services/api'
import { openExternal } from '@/services/platform'
import type { AccountOverview, DeviceLoginStart, RelayToken } from '@/services/types'

const loading = ref(true)
const busy = ref(false)
const error = ref('')
const device = ref<DeviceLoginStart | null>(null)
const auth = reactive({ signedIn: false, username: '', serverOrigin: '' })
const overview = ref<AccountOverview | null>(null)
const overviewError = ref('')
const tokens = ref<RelayToken[]>([])
const relayError = ref('')
let pollTimer: ReturnType<typeof setTimeout> | undefined

const applyAuth = (status: Awaited<ReturnType<typeof authService.status>>) => {
  auth.signedIn = status.signedIn
  auth.username = status.username || ''
  auth.serverOrigin = status.serverOrigin || ''
}

const initialize = async () => {
  try {
    applyAuth(await authService.status())
    if (auth.signedIn) await Promise.all([loadOverview(), loadRelay()])
  } catch (cause) {
    error.value = String(cause)
  } finally {
    loading.value = false
  }
}

let unlistenDeepLink: (() => void) | undefined

const completePkce = async (callbackUrl: string) => {
  busy.value = true
  try {
    applyAuth(await authService.completePkce(callbackUrl))
    await Promise.all([loadOverview(), loadRelay()])
  } catch (cause) {
    error.value = String(cause)
  } finally {
    busy.value = false
  }
}

const startPkce = async () => {
  busy.value = true
  error.value = ''
  try {
    const start = await authService.beginPkce()
    await openExternal(start.authorizeUrl)
  } catch (cause) {
    error.value = String(cause)
  } finally {
    busy.value = false
  }
}

const startDevice = async () => {
  busy.value = true
  error.value = ''
  try {
    device.value = await authService.beginDevice('Quyan Android')
    await openExternal(device.value.verificationUriComplete)
    schedulePoll(device.value.interval)
  } catch (cause) {
    error.value = String(cause)
  } finally {
    busy.value = false
  }
}

const schedulePoll = (seconds: number) => {
  clearTimeout(pollTimer)
  pollTimer = setTimeout(pollDevice, Math.max(1, seconds) * 1000)
}

const pollDevice = async () => {
  if (!device.value) return
  try {
    if (!device.value) return
    const status = await authService.pollDevice(device.value.deviceCode)
    applyAuth(status)
    await Promise.all([loadOverview(), loadRelay()])
  } catch (cause) {
    const message = String(cause)
    if (message.includes('authorization_pending')) schedulePoll(device.value.interval)
    else if (message.includes('slow_down')) schedulePoll(device.value.interval + 5)
    else if (!message.includes('canceled')) error.value = message
  }
}

const openDevicePage = async () => {
  if (device.value) await openExternal(device.value.verificationUriComplete)
}
const cancelDevice = () => {
  clearTimeout(pollTimer)
  device.value = null
  error.value = ''
}
const loadOverview = async () => {
  try {
    overview.value = await accountService.overview()
    overviewError.value = ''
  } catch (cause) {
    overviewError.value = String(cause)
  }
}
const loadRelay = async () => {
  try {
    tokens.value = (await relayService.list()).items
    relayError.value = ''
  } catch (cause) {
    relayError.value = String(cause)
  }
}
const extractTwoFactorChallenge = (cause: unknown) => {
  const message = String(cause)
  try {
    const value = JSON.parse(message) as {
      code?: number
      data?: { challengeToken?: string }
    }
    if (value.code === 1018 && value.data?.challengeToken) return value.data.challengeToken
  } catch {
    return null
  }
  return null
}

const completeTwoFactor = async (challengeToken: string) => {
  const code = window.prompt('输入二次验证码')?.trim()
  if (!code) return null
  const verified = await relayService.verifyTwoFactor(challengeToken, code)
  return verified.oneTimeToken || null
}

const createToken = async () => {
  const name = window.prompt('为新 Relay Token 命名')?.trim()
  if (!name) return
  busy.value = true
  try {
    try {
      await relayService.create(name)
    } catch (cause) {
      const challengeToken = extractTwoFactorChallenge(cause)
      if (!challengeToken) throw cause
      const oneTimeToken = await completeTwoFactor(challengeToken)
      if (!oneTimeToken) throw new Error('二次验证已取消')
      await relayService.create(name, oneTimeToken)
    }
    await loadRelay()
  } catch (cause) {
    relayError.value = String(cause)
  } finally {
    busy.value = false
  }
}
const signOut = async () => {
  busy.value = true
  try {
    await authService.signOut()
    auth.signedIn = false
    overview.value = null
    tokens.value = []
  } catch (cause) {
    error.value = String(cause)
  } finally {
    busy.value = false
  }
}
const formatNumber = (value: number) =>
  new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 }).format(value)
onMounted(async () => {
  await initialize()
  const pending = await authService.takeDeepLink().catch(() => null)
  if (pending) await completePkce(pending)
  if ('__TAURI_INTERNALS__' in window) {
    const { listen } = await import('@tauri-apps/api/event')
    unlistenDeepLink = await listen<string>('oauth-callback', (event) => {
      void completePkce(event.payload)
    })
  }
})

onUnmounted(() => unlistenDeepLink?.())
</script>
