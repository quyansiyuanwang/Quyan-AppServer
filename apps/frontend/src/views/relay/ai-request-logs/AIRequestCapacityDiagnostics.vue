<template>
  <section>
    <h4>{{ i18ns.t('aiRequestLogs.capacity') }}</h4>
    <p v-if="!snapshot">{{ i18ns.t('aiRequestLogs.unrecorded') }}</p>
    <el-descriptions v-else :column="1" border>
      <el-descriptions-item v-for="entry in entries" :key="entry.key" :label="i18ns.t(entry.label)">
        <template v-if="entry.value">
          {{ i18ns.t(resultLabels[entry.value.result]) }} ·
          {{ i18ns.t('aiRequestLogs.capacityActive') }}:
          {{ entry.value.active ?? i18ns.t('aiRequestLogs.capacityUnknown') }} /
          {{ entry.value.limit }} · {{ i18ns.t('aiRequestLogs.capacityWait') }}:
          {{ entry.value.waitMs }} ms · {{ i18ns.t('aiRequestLogs.capacityBudget') }}:
          {{ entry.value.timeoutMs }} ms
          <template v-if="entry.value.queued != null && entry.value.queueLimit != null">
            · {{ i18ns.t('aiRequestLogs.capacityQueue') }}: {{ entry.value.queued }} /
            {{ entry.value.queueLimit }}
          </template>
          <el-tag v-if="entry.value.memoryPressure" size="small" type="warning">{{
            i18ns.t('aiRequestLogs.memoryPressure')
          }}</el-tag>
        </template>
        <span v-else>{{ i18ns.t('aiRequestLogs.capacityNotEntered') }}</span>
      </el-descriptions-item>
    </el-descriptions>
  </section>
</template>
<script setup lang="ts">
import { computed } from 'vue'
import type {
  AiRequestLogCapacityDiagnosticsDto,
  AiRequestLogCapacityResult,
} from '@/client/types.gen'
import { i18ns } from '@/locales'
const props = defineProps<{ snapshot?: AiRequestLogCapacityDiagnosticsDto }>()
const entries = computed(
  () =>
    [
      { key: 'admission', label: 'aiRequestLogs.localCapacity', value: props.snapshot?.admission },
      {
        key: 'relay',
        label:
          props.snapshot?.relay?.scope === 'relay-images'
            ? 'aiRequestLogs.imageCapacity'
            : props.snapshot?.relay
              ? 'aiRequestLogs.userCapacity'
              : 'aiRequestLogs.relayCapacity',
        value: props.snapshot?.relay,
      },
    ] as const,
)
const resultLabels = {
  admitted: 'aiRequestLogs.capacityAdmitted',
  'queue-full': 'aiRequestLogs.capacityQueueFull',
  'queue-timeout': 'aiRequestLogs.capacityQueueTimeout',
  'limit-exceeded': 'aiRequestLogs.capacityLimitExceeded',
  'backend-unavailable': 'aiRequestLogs.capacityBackendUnavailable',
  aborted: 'aiRequestLogs.interrupted',
} as const satisfies Record<AiRequestLogCapacityResult, string>
</script>
