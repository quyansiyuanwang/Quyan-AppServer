<template>
  <main class="device-authorization">
    <el-card class="device-card">
      <h1>{{ i18ns.t('deviceLogin.title') }}</h1>
      <p>{{ i18ns.t('deviceLogin.safety') }}</p>
      <el-alert v-if="error" :title="error" type="error" :closable="false" role="alert" />
      <el-result
        v-if="terminal"
        :icon="terminal === 'approved' ? 'success' : 'info'"
        :title="i18ns.t(terminal === 'approved' ? 'deviceLogin.approved' : 'deviceLogin.denied')"
        :sub-title="i18ns.t('deviceLogin.returnToCli')"
      />
      <template v-else>
        <el-form v-if="!preview" @submit.prevent="load">
          <el-form-item :label="i18ns.t('deviceLogin.code')">
            <el-input
              v-model="code"
              :aria-label="i18ns.t('deviceLogin.code')"
              maxlength="9"
              placeholder="XXXX-XXXX"
              autocomplete="off"
              @input="error = ''"
            />
          </el-form-item>
          <el-button
            type="primary"
            native-type="submit"
            :loading="loading"
            :disabled="!validCode"
            >{{ i18ns.t('deviceLogin.continue') }}</el-button
          >
        </el-form>
        <section v-else>
          <h2>{{ preview.client.name }}</h2>
          <p>{{ preview.deviceName }}</p>
          <p class="device-code">{{ preview.userCode }}</p>
          <p>{{ i18ns.t('deviceLogin.matchCode') }}</p>
          <h3>{{ i18ns.t('deviceLogin.scopes') }}</h3>
          <ul>
            <li v-for="scope in preview.scopeDetails" :key="scope.scope">
              {{ localizeOAuthScope(scope) }}
              <el-tag v-if="scope.riskLevel === 'high'" type="warning" size="small">{{
                i18ns.t('oauthAuthorize.highRisk')
              }}</el-tag>
              <el-tag
                v-if="preview.unavailableScopes.includes(scope.scope)"
                type="danger"
                size="small"
                >{{ i18ns.t('oauthAuthorize.unavailable') }}</el-tag
              >
              <p>{{ localizeOAuthScope(scope, true) }}</p>
            </li>
          </ul>
          <p>
            {{ i18ns.t('deviceLogin.expiresAt') }}:
            {{ new Date(preview.expiresAt).toLocaleString() }}
          </p>
          <el-alert
            v-if="expired"
            :title="i18ns.t('deviceLogin.expired')"
            type="warning"
            :closable="false"
          />
          <el-button
            type="primary"
            :loading="loading"
            :disabled="expired || preview.unavailableScopes.length > 0"
            @click="decide(true)"
            >{{ i18ns.t('deviceLogin.approve') }}</el-button
          >
          <el-button :disabled="loading || expired" @click="decide(false)">{{
            i18ns.t('deviceLogin.deny')
          }}</el-button>
          <el-button :disabled="loading" @click="changeCode">{{
            i18ns.t('deviceLogin.changeCode')
          }}</el-button>
        </section>
      </template>
    </el-card>
  </main>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { i18ns } from '@/locales'
import { sessionCoordinator } from '@/service/sessionCoordinator'
import { OAuthDeviceFrontendService } from '@/service/oauthDeviceService'
import type { OAuthDevicePreviewDto } from '@/client/types.gen'
import { getErrorMessage } from '@/utils/error-utils'
import { localizeOAuthScope } from '@/utils/oauth-scope-label'

const route = useRoute()
const router = useRouter()
const service = OAuthDeviceFrontendService.getInstance()
const code = ref(typeof route.query.user_code === 'string' ? route.query.user_code : '')
const preview = ref<OAuthDevicePreviewDto | null>(null)
const terminal = ref<'approved' | 'denied' | null>(null)
const loading = ref(false)
const error = ref('')
const now = ref(Date.now())
const validCode = computed(() =>
  /^[BCDFGHJKLMNPQRSTVWXYZ2-9]{4}-?[BCDFGHJKLMNPQRSTVWXYZ2-9]{4}$/i.test(code.value.trim()),
)
const expired = computed(() =>
  Boolean(preview.value && new Date(preview.value.expiresAt).getTime() <= now.value),
)
let timer: ReturnType<typeof setInterval> | undefined
function changeCode() {
  preview.value = null
  error.value = ''
}
const ensureLogin = async () => {
  if (await sessionCoordinator.ensureSession()) return true
  await router.replace({ name: 'login', query: { redirect: route.fullPath } })
  return false
}
async function load() {
  if (!validCode.value || loading.value) return
  loading.value = true
  error.value = ''
  try {
    if (await ensureLogin()) preview.value = await service.preview(code.value.trim())
  } catch (cause) {
    error.value = getErrorMessage(cause, i18ns.t('deviceLogin.failed'))
  } finally {
    loading.value = false
  }
}
async function decide(approve: boolean) {
  if (!preview.value || loading.value || expired.value) return
  loading.value = true
  error.value = ''
  try {
    terminal.value = (await service.decide(preview.value.userCode, approve)).status
  } catch (cause) {
    error.value = getErrorMessage(cause, i18ns.t('deviceLogin.failed'))
  } finally {
    loading.value = false
  }
}
onMounted(async () => {
  timer = setInterval(() => {
    now.value = Date.now()
  }, 1000)
  if ((await ensureLogin()) && validCode.value) await load()
})
onBeforeUnmount(() => clearInterval(timer))
</script>

<style scoped>
.device-authorization {
  display: grid;
  place-items: center;
  min-height: 100vh;
  padding: 24px;
  box-sizing: border-box;
}
.device-card {
  width: min(560px, 100%);
  overflow-wrap: anywhere;
}
.device-code {
  font-size: 2rem;
  letter-spacing: 0.15em;
  font-family: monospace;
}
</style>
