<template>
  <el-card class="section-card page-card">
    <h3>{{ i18ns.t('deviceLogin.devices') }}</h3>
    <p>{{ i18ns.t('deviceLogin.sessionsDescription') }}</p>
    <el-alert v-if="error" :title="error" type="error" :closable="false" role="alert" />
    <el-button :loading="loading" @click="load">{{ i18ns.t('deviceLogin.refresh') }}</el-button>
    <el-table v-loading="loading" :data="items" :empty-text="i18ns.t('deviceLogin.empty')">
      <el-table-column prop="deviceName" :label="i18ns.t('deviceLogin.device')" min-width="150" />
      <el-table-column prop="clientName" :label="i18ns.t('deviceLogin.client')" min-width="120" />
      <el-table-column :label="i18ns.t('deviceLogin.scopes')" min-width="180"
        ><template #default="{ row }">{{ row.scopes.join(', ') }}</template></el-table-column
      >
      <el-table-column :label="i18ns.t('deviceLogin.grantedAt')" min-width="170"
        ><template #default="{ row }">{{
          new Date(row.grantedAt).toLocaleString()
        }}</template></el-table-column
      >
      <el-table-column :label="i18ns.t('deviceLogin.lastUsed')" min-width="170"
        ><template #default="{ row }">{{
          new Date(row.lastUsedAt).toLocaleString()
        }}</template></el-table-column
      >
      <el-table-column :label="i18ns.t('deviceLogin.expiresAt')" min-width="170"
        ><template #default="{ row }">{{
          new Date(row.idleExpiresAt).toLocaleString()
        }}</template></el-table-column
      >
      <el-table-column :label="i18ns.t('deviceLogin.status')" min-width="110"
        ><template #default="{ row }">{{
          i18ns.t(
            row.revokedAt
              ? 'deviceLogin.revoked'
              : new Date(row.idleExpiresAt).getTime() <= Date.now()
                ? 'deviceLogin.expired'
                : 'deviceLogin.active',
          )
        }}</template></el-table-column
      >
      <el-table-column width="120"
        ><template #default="{ row }"
          ><el-button
            type="danger"
            :disabled="!!row.revokedAt || loading || revoking !== null"
            @click="revoke(row)"
            >{{ i18ns.t('deviceLogin.revoke') }}</el-button
          ></template
        ></el-table-column
      >
    </el-table>
    <el-pagination
      v-model:current-page="page"
      v-model:page-size="pageSize"
      :total="total"
      :page-sizes="[10, 20, 50]"
      layout="prev, pager, next, sizes, total"
      :disabled="loading"
      @current-change="load"
      @size-change="resize"
    />
  </el-card>
</template>
<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { i18ns } from '@/locales'
import { OAuthDeviceFrontendService } from '@/service/oauthDeviceService'
import type { OAuthDeviceSessionDto } from '@/client/types.gen'
import { ElMessageBox } from '@/utils/elementPlusRuntime'
import { getErrorMessage } from '@/utils/error-utils'
const service = OAuthDeviceFrontendService.getInstance()
const items = ref<OAuthDeviceSessionDto[]>([])
const page = ref(1)
const pageSize = ref(20)
const total = ref(0)
const loading = ref(false)
const error = ref('')
const revoking = ref<string | null>(null)
let generation = 0
async function load() {
  const request = ++generation
  loading.value = true
  error.value = ''
  try {
    const result = await service.list(page.value, pageSize.value)
    if (request !== generation) return
    items.value = result.items
    total.value = result.total
  } catch (cause) {
    if (request === generation) error.value = getErrorMessage(cause, i18ns.t('deviceLogin.failed'))
  } finally {
    if (request === generation) loading.value = false
  }
}
function resize() {
  page.value = 1
  void load()
}
async function revoke(device: OAuthDeviceSessionDto) {
  try {
    await ElMessageBox.confirm(
      i18ns.t('deviceLogin.revokeConfirm', { device: device.deviceName }),
      i18ns.t('deviceLogin.revoke'),
      { type: 'warning' },
    )
  } catch {
    return
  }
  revoking.value = device.id
  try {
    await service.revoke(device.id)
    await load()
  } catch (cause) {
    error.value = getErrorMessage(cause, i18ns.t('deviceLogin.failed'))
  } finally {
    revoking.value = null
  }
}
onMounted(load)
</script>
