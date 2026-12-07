<template>
  <div class="diagnostics-time-filter">
    <el-date-picker
      v-model="range"
      type="datetimerange"
      :value-on-clear="null"
      :shortcuts="shortcuts"
      :start-placeholder="i18ns.t('aiRequestLogs.oneHourAgo')"
      :end-placeholder="i18ns.t('aiRequestLogs.liveNow')"
    />
    <el-button v-if="range" link type="primary" @click="range = null">{{
      i18ns.t('aiRequestLogs.liveRange')
    }}</el-button>
  </div>
</template>
<script setup lang="ts">
import { computed } from 'vue'
import { RELAY_DIAGNOSTICS_WINDOW } from '@quyan/shared'
import { i18ns } from '@/locales'
import type { DiagnosticsDateRange } from './useDiagnosticsList'

const range = defineModel<DiagnosticsDateRange>({ required: true })
const shortcuts = computed(() => [
  {
    text: i18ns.t('aiRequestLogs.lastDay'),
    value: () => {
      const end = new Date()
      return [
        new Date(
          end.getTime() - RELAY_DIAGNOSTICS_WINDOW.maxHours * RELAY_DIAGNOSTICS_WINDOW.hourMs,
        ),
        end,
      ]
    },
  },
])
</script>
<style scoped>
.diagnostics-time-filter :deep(.el-date-editor) {
  width: 100%;
}
</style>
