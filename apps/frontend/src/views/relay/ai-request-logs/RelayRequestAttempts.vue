<template>
  <section class="relay-attempts">
    <h3>{{ i18ns.t('aiRequestLogs.relayRecords') }}</h3>
    <el-alert v-if="error" type="info" :closable="false" show-icon>{{ error }}</el-alert>
    <el-table
      v-loading="loading"
      :data="attempts"
      row-key="id"
      :empty-text="i18ns.t('aiRequestLogs.noRelayRecords')"
    >
      <el-table-column v-if="mayTrace" :label="i18ns.t('relay.executionChannel')" min-width="170">
        <template #default="{ row }">{{
          row.executionChannelName || row.executionChannelId || i18ns.t('aiRequestLogs.unrecorded')
        }}</template>
      </el-table-column>
      <el-table-column prop="statusCode" :label="i18ns.t('aiRequestLogs.statusCode')" width="105" />
      <el-table-column :label="i18ns.t('aiRequestLogs.path')" min-width="185" show-overflow-tooltip>
        <template #default="{ row }">{{ row.method }} {{ row.path }}</template>
      </el-table-column>
      <el-table-column prop="totalTokens" :label="i18ns.t('balance.totalTokens')" width="110" />
      <el-table-column :label="i18ns.t('aiRequestLogs.firstByte')" min-width="115">
        <template #default="{ row }">{{ timing(row.timeToFirstByte) }}</template>
      </el-table-column>
      <el-table-column :label="i18ns.t('aiRequestLogs.outputTime')" min-width="115">
        <template #default="{ row }">{{ timing(row.totalOutputTime) }}</template>
      </el-table-column>
      <el-table-column :label="i18ns.t('aiRequestLogs.time')" min-width="170">
        <template #default="{ row }">{{ new Date(row.createTime).toLocaleString() }}</template>
      </el-table-column>
    </el-table>
  </section>
</template>
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Permission } from '@quyan/shared'
import { usePermissionStore } from '@/stores/permissionStore'
import type {
  RelayRequestDiagnosticAttemptDto,
  RelayRequestRouteTraceAttemptDto,
} from '@/client/types.gen'
import { aiRequestLogService } from '@/service/aiRequestLogService'
import { i18ns } from '@/locales'

const props = defineProps<{
  relayTokenId: string
  requestId: string
  initial?: RelayRequestDiagnosticAttemptDto[]
}>()
const permissions = usePermissionStore()
const mayTrace = computed(
  () =>
    permissions.hasPermission(Permission.RELAY_REQUEST_ROUTE_TRACE_READ) &&
    permissions.hasPermission(Permission.RELAY_CHANNEL_POOL_METADATA_READ),
)
const attempts = shallowRef<RelayRequestRouteTraceAttemptDto[]>(props.initial ?? [])
const loading = ref(false)
const error = ref('')
let controller: AbortController | undefined
const timing = (ms?: number) => (ms == null ? '—' : `${ms} ms`)
const load = async () => {
  controller?.abort()
  controller = new AbortController()
  const { signal } = controller
  const scope = { relayTokenId: props.relayTokenId, requestId: props.requestId }
  attempts.value = props.initial ?? []
  error.value = ''
  loading.value = true
  try {
    if (!props.initial) {
      const basic = await aiRequestLogService.relayRecord(scope, signal)
      if (signal.aborted) return
      attempts.value = basic.attempts
    }
    if (mayTrace.value && attempts.value.length) {
      try {
        const trace = await aiRequestLogService.relayRecordRouteTrace(scope, signal)
        if (!signal.aborted) attempts.value = trace.attempts
      } catch {
        if (!signal.aborted) error.value = i18ns.t('aiRequestLogs.routeTraceUnavailable')
      }
    }
  } catch {
    if (!signal.aborted) error.value = i18ns.t('aiRequestLogs.noRelayRecords')
  } finally {
    if (!signal.aborted) loading.value = false
  }
}
watch(() => [props.relayTokenId, props.requestId, props.initial, mayTrace.value], load, {
  immediate: true,
})
onBeforeUnmount(() => controller?.abort())
</script>
