<template>
  <main class="ai-request-logs-page">
    <h1>{{ i18ns.t('aiRequestLogs.title') }}</h1>
    <el-radio-group v-if="canReadLogs && canReadRelay" v-model="tab" class="request-log-views">
      <el-radio-button value="logs">{{ i18ns.t('aiRequestLogs.title') }}</el-radio-button>
      <el-radio-button value="relay">{{ i18ns.t('aiRequestLogs.relayRecords') }}</el-radio-button>
    </el-radio-group>
    <AIRequestLogList v-if="tab === 'logs' && canReadLogs" />
    <RelayRecordsView v-else-if="canReadRelay" />
  </main>
</template>
<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Permission } from '@quyan/shared'
import { usePermissionStore } from '@/stores/permissionStore'
import { i18ns } from '@/locales'
import AIRequestLogList from './ai-request-logs/AIRequestLogList.vue'
import RelayRecordsView from './ai-request-logs/RelayRecordsView.vue'

const route = useRoute()
const router = useRouter()
const permissions = usePermissionStore()
const canReadLogs = computed(() => permissions.hasPermission(Permission.RELAY_AI_REQUEST_LOG_READ))
const canReadRelay = computed(() =>
  permissions.hasPermission(Permission.RELAY_REQUEST_DIAGNOSTICS_READ),
)
const tab = computed({
  get: () =>
    canReadRelay.value && (!canReadLogs.value || route.query.tab === 'relay') ? 'relay' : 'logs',
  set: (value: string) =>
    void router.replace({
      query: { ...route.query, tab: value === 'relay' ? 'relay' : undefined },
    }),
})
</script>
<style scoped>
.ai-request-logs-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 24px;
}
h1 {
  font-size: 24px;
  margin: 0;
}
@media (max-width: 640px) {
  .ai-request-logs-page {
    padding: 12px;
  }
}
</style>
