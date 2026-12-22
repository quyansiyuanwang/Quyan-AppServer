<template>
  <section class="relay-records">
    <header>
      <p>{{ i18ns.t('aiRequestLogs.relayRecordsDescription') }}</p>
      <el-button :icon="Refresh" :loading="loading" @click="search">{{
        i18ns.t('refresh')
      }}</el-button>
    </header>
    <el-alert v-if="error" type="error" :closable="false" show-icon>{{ error }}</el-alert>
    <form class="filters" @submit.prevent="search">
      <DiagnosticsTimeFilter v-model="range" />
      <el-input
        v-model="requestId"
        :maxlength="64"
        clearable
        :placeholder="i18ns.t('aiRequestLogs.requestId')"
      />
      <el-input
        v-model="keyword"
        :maxlength="100"
        clearable
        :placeholder="i18ns.t('aiRequestLogs.relayKeyword')"
      />
      <el-select v-model="outcome" clearable :placeholder="i18ns.t('aiRequestLogs.outcome')">
        <el-option value="success" :label="i18ns.t('aiRequestLogs.success')" />
        <el-option value="client-error" label="4xx" />
        <el-option value="server-error" label="5xx" />
      </el-select>
      <div class="actions">
        <el-button type="primary" native-type="submit" :icon="Search">{{
          i18ns.t('search')
        }}</el-button>
        <el-button @click="reset">{{ i18ns.t('reset') }}</el-button>
      </div>
    </form>
    <el-table v-loading="loading" :data="records" :row-key="rowKey" @row-click="open">
      <el-table-column
        prop="requestId"
        :label="i18ns.t('aiRequestLogs.requestId')"
        min-width="250"
        show-overflow-tooltip
      />
      <el-table-column prop="username" :label="i18ns.t('aiRequestLogs.user')" min-width="120" />
      <el-table-column
        prop="relayTokenName"
        :label="i18ns.t('aiRequestLogs.token')"
        min-width="120"
      />
      <el-table-column :label="i18ns.t('aiRequestLogs.attemptCount')" width="110">
        <template #default="{ row }">{{ row.attempts.length }}</template>
      </el-table-column>
      <el-table-column :label="i18ns.t('aiRequestLogs.time')" min-width="180">
        <template #default="{ row }">{{ new Date(row.createTime).toLocaleString() }}</template>
      </el-table-column>
      <el-table-column :label="i18ns.t('aiRequestLogs.actions')" width="100">
        <template #default="{ row }">
          <el-button link type="primary" @click.stop="open(row)">{{
            i18ns.t('aiRequestLogs.detail')
          }}</el-button>
        </template>
      </el-table-column>
    </el-table>
    <el-pagination
      :current-page="page"
      :page-size="pageSize"
      :total="total"
      :page-sizes="[20, 50, 100]"
      layout="total, sizes, prev, pager, next"
      @current-change="changePage"
      @size-change="changePageSize"
    />
    <el-drawer
      v-model="drawer"
      :title="selected?.requestId"
      size="min(1000px, 100vw)"
      destroy-on-close
      @closed="selected = null"
    >
      <template v-if="selected">
        <p>
          {{ selected.username || selected.userId }} ·
          {{ selected.relayTokenName || selected.relayTokenId }}
        </p>
        <RelayRequestAttempts
          :key="rowKey(selected)"
          :relay-token-id="selected.relayTokenId"
          :request-id="selected.requestId"
          :initial="selected.attempts"
        />
      </template>
    </el-drawer>
  </section>
</template>
<script setup lang="ts">
import { onMounted, ref, shallowRef } from 'vue'
import { Refresh, Search } from '@element-plus/icons-vue'
import { i18ns } from '@/locales'
import { aiRequestLogService, type RelayRecordsFilters } from '@/service/aiRequestLogService'
import type { RelayRequestDiagnosticDto } from '@/client/types.gen'
import DiagnosticsTimeFilter from './DiagnosticsTimeFilter.vue'
import RelayRequestAttempts from './RelayRequestAttempts.vue'
import {
  diagnosticsDates,
  useDiagnosticsList,
  type DiagnosticsDateRange,
} from './useDiagnosticsList'

const range = ref<DiagnosticsDateRange>(null)
const keyword = ref('')
const requestId = ref('')
const outcome = ref<RelayRecordsFilters['outcome'] | ''>('')
const drawer = ref(false)
const selected = shallowRef<RelayRequestDiagnosticDto | null>(null)
const rowKey = (row: RelayRequestDiagnosticDto) => row.relayTokenId + ':' + row.requestId
const { records, total, page, pageSize, loading, error, apply, changePage, changePageSize } =
  useDiagnosticsList<RelayRequestDiagnosticDto, RelayRecordsFilters>(
    async (query, signal) => {
      const result = await aiRequestLogService.relayRecords(query, signal)
      return { items: result.records, total: result.total }
    },
    () => i18ns.t('aiRequestLogs.relayRecordsFailed'),
  )
const search = () => {
  const dates = diagnosticsDates(range.value)
  apply(
    dates && {
      ...dates,
      requestId: requestId.value || undefined,
      keyword: keyword.value || undefined,
      outcome: outcome.value || undefined,
    },
    i18ns.t('aiRequestLogs.invalidFilters'),
  )
}
const reset = () => {
  range.value = null
  keyword.value = requestId.value = outcome.value = ''
  search()
}
const open = (row: RelayRequestDiagnosticDto) => {
  selected.value = row
  drawer.value = true
}
onMounted(search)
</script>
<style scoped>
.relay-records {
  display: grid;
  gap: 12px;
  min-width: 0;
}
header {
  display: flex;
  justify-content: space-between;
  gap: 12px;
}
header p {
  color: var(--el-text-color-secondary);
  margin: 0;
}
.filters {
  display: grid;
  grid-template-columns: minmax(280px, 2fr) repeat(3, minmax(130px, 1fr)) auto;
  gap: 8px;
  align-items: start;
}
.actions {
  white-space: nowrap;
}
.el-pagination {
  justify-content: flex-end;
  overflow: auto;
}
@media (max-width: 1140px) {
  .filters {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 640px) {
  .filters {
    grid-template-columns: minmax(0, 1fr);
  }
  .el-pagination {
    justify-content: flex-start;
  }
}
</style>
