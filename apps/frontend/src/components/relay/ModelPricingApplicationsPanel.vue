<template>
  <el-card shadow="never" class="pricing-applications">
    <template #header>
      <div class="panel-heading">
        <div>
          <h3>{{ i18ns.t('relay.pricingApplications') }}</h3>
          <p>
            {{ i18ns.t(management ? 'relay.pricingReviewHelp' : 'relay.pricingApplicationHelp') }}
          </p>
        </div>
        <el-button v-if="!management" type="primary" :icon="Plus" @click="open()">{{
          i18ns.t('relay.applyModelPricing')
        }}</el-button>
      </div>
    </template>
    <div class="panel-toolbar">
      <el-select
        v-model="status"
        clearable
        :placeholder="i18ns.t('relay.submissionStatus')"
        @change="load(1)"
      >
        <el-option v-for="item in statuses" :key="item" :value="item" :label="statusLabel(item)" />
      </el-select>
      <el-button :icon="Refresh" @click="refresh">{{ i18ns.t('relay.pricingRefresh') }}</el-button>
    </div>
    <el-alert
      v-if="loadError"
      :title="i18ns.t('relay.loadFailed')"
      type="error"
      :closable="false"
    />
    <el-table :data="items" v-loading="loading" size="small">
      <el-table-column :label="i18ns.t('relay.pricingModelName')" min-width="180"
        ><template #default="{ row }"
          ><strong>{{ row.proposedPricing.model }}</strong>
          <div class="muted">{{ row.proposedPricing.modelId }}</div></template
        ></el-table-column
      >
      <el-table-column
        v-if="management"
        prop="submittedByUserId"
        :label="i18ns.t('relay.pricingApplicant')"
        min-width="160"
      />
      <el-table-column :label="i18ns.t('relay.pricingSuggested')" min-width="170"
        ><template #default="{ row }">{{
          summarize(row.proposedPricing)
        }}</template></el-table-column
      >
      <el-table-column :label="i18ns.t('relay.submissionStatus')" width="130"
        ><template #default="{ row }"
          ><el-tag
            :type="
              row.reviewStatus === 'approved'
                ? 'success'
                : row.reviewStatus === 'rejected'
                  ? 'danger'
                  : 'warning'
            "
            >{{ statusLabel(row.reviewStatus) }}</el-tag
          ></template
        ></el-table-column
      >
      <el-table-column :label="i18ns.t('relay.pricingFinal')" min-width="170"
        ><template #default="{ row }">{{
          row.finalPricing ? summarize(row.finalPricing) : '—'
        }}</template></el-table-column
      >
      <el-table-column prop="reviewReason" :label="i18ns.t('relay.reviewReason')" min-width="160" />
      <el-table-column :label="i18ns.t('actions')" width="150"
        ><template #default="{ row }">
          <el-button
            v-if="management"
            :disabled="!canReview && row.reviewStatus === 'pending'"
            link
            type="primary"
            @click="openReview(row)"
            >{{ i18ns.t('relay.pricingReview') }}</el-button
          >
          <el-button
            v-else-if="row.reviewStatus === 'rejected'"
            link
            type="primary"
            @click="open(row.proposedPricing, row.description)"
            >{{ i18ns.t('relay.pricingResubmit') }}</el-button
          >
        </template></el-table-column
      >
    </el-table>
    <el-pagination
      class="panel-pagination"
      v-model:current-page="page"
      v-model:page-size="pageSize"
      :total="total"
      :page-sizes="[10, 20, 50]"
      layout="total, sizes, prev, pager, next"
      @current-change="load"
      @size-change="load(1)"
    />
    <el-drawer
      v-model="visible"
      :title="i18ns.t(management ? 'relay.pricingReview' : 'relay.applyModelPricing')"
      :size="isDesktop ? 'min(760px, calc(100vw - 48px))' : '100%'"
      append-to-body
      destroy-on-close
      :close-on-click-modal="!saving"
      :close-on-press-escape="!saving"
      :show-close="!saving"
    >
      <el-alert
        v-if="!management"
        type="info"
        :closable="false"
        :title="i18ns.t('relay.pricingApplicationHelp')"
        class="mb-4"
      />
      <template v-if="reviewing">
        <el-descriptions :column="1" border class="mb-4">
          <el-descriptions-item :label="i18ns.t('relay.pricingSuggested')"
            >{{ summarize(reviewing.proposedPricing) }} ·
            {{ reviewing.proposedPricing.supportedFormats }}</el-descriptions-item
          >
          <el-descriptions-item :label="i18ns.t('relay.pricingDescription')">{{
            reviewing.description || '—'
          }}</el-descriptions-item>
        </el-descriptions>
      </template>
      <el-form
        ref="formRef"
        :model="pricing"
        :rules="pricingRules"
        label-position="top"
        :disabled="saving || readOnly"
        scroll-to-error
        @submit.prevent
      >
        <el-form-item v-if="!management" :label="i18ns.t('relay.pricingUseTemplate')">
          <el-select
            filterable
            clearable
            :loading="templatesLoading"
            @change="applyTemplate"
            class="full-width"
            ><el-option
              v-for="model in templates"
              :key="model.model"
              :value="model.model"
              :label="model.model"
          /></el-select>
        </el-form-item>
        <ModelPricingFields v-model:value="pricing" />
        <el-form-item v-if="!management" :label="i18ns.t('relay.pricingDescription')"
          ><el-input
            v-model="description"
            type="textarea"
            :rows="3"
            maxlength="1000"
            show-word-limit
        /></el-form-item>
        <el-form-item v-else :label="i18ns.t('relay.reviewReason')"
          ><el-input v-model="reason" type="textarea" :rows="3" maxlength="1000" show-word-limit
        /></el-form-item>
      </el-form>
      <template #footer
        ><div class="panel-footer">
          <el-button :disabled="saving" @click="visible = false">{{ i18ns.t('cancel') }}</el-button>
          <template v-if="management && !readOnly"
            ><el-button type="danger" :loading="saving" @click="submit('reject')">{{
              i18ns.t('relay.pricingReject')
            }}</el-button
            ><el-button type="primary" :loading="saving" @click="submit('approve')">{{
              i18ns.t('relay.pricingApprove')
            }}</el-button></template
          >
          <el-button v-else-if="!management" type="primary" :loading="saving" @click="submit()">{{
            i18ns.t('relay.applyModelPricing')
          }}</el-button>
        </div></template
      >
    </el-drawer>
  </el-card>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { FormInstance, FormRules } from 'element-plus'
import { MODEL_ID_PATTERN } from '@/views/relay/relay-settings/relayModelRates'
import { Plus, Refresh } from '@element-plus/icons-vue'
import { i18ns } from '@/locales'
import { Permission } from '@/constant/permission'
import { usePermissionStore } from '@/stores/permissionStore'
import { usePageDevice } from '@/composables/usePageDevice'
import { ElMessage } from '@/utils/elementPlusRuntime'
import { showRequestErrorNotice } from '@/utils/requestErrorNotice'
import { modelPricingService } from '@/service/modelPricingService'
import { modelPricingApplicationService } from '@/service/modelPricingApplicationService'
import ModelPricingFields from './ModelPricingFields.vue'
import type {
  ModelPricingApplicationDto,
  ModelPricingApplicationStatus,
  ModelPricingDto,
  ModelPricingItemDto,
} from '@/client/types.gen'

const props = defineProps<{ management?: boolean; beforeApprove?: () => Promise<boolean> }>()
const emit = defineEmits<{ approved: []; refresh: [] }>()
const { isDesktop } = usePageDevice()
const permissions = usePermissionStore()
const canReview = computed(() => permissions.hasPermission(Permission.MODEL_PRICING_UPDATE))
const statuses: ModelPricingApplicationStatus[] = ['pending', 'approved', 'rejected']
const status = ref<ModelPricingApplicationStatus | ''>(props.management ? 'pending' : '')
const statusLabel = (s: ModelPricingApplicationStatus) =>
  i18ns.t(
    (
      {
        pending: 'relay.submissionStatusPending',
        approved: 'relay.submissionStatusApproved',
        rejected: 'relay.submissionStatusRejected',
      } as const
    )[s],
  )
const items = ref<ModelPricingApplicationDto[]>([]),
  total = ref(0),
  page = ref(1),
  pageSize = ref(20)
const loading = ref(false),
  loadError = ref(false),
  saving = ref(false),
  visible = ref(false)
const reviewing = ref<ModelPricingApplicationDto>(),
  description = ref(''),
  reason = ref('')
const readOnly = computed(
  () => props.management && (reviewing.value?.reviewStatus !== 'pending' || !canReview.value),
)
const emptyPricing = (): ModelPricingItemDto => ({
  model: '',
  modelId: '',
  pricingType: 'token-based',
  inputPrice: 0,
  outputPrice: 0,
  fixedPrice: 0,
  cacheCreationMultiplier: 1.25,
  cacheReadMultiplier: 0.1,
  supportedFormats: 'openai-chat-completions',
})
const pricing = ref<ModelPricingItemDto>(emptyPricing())
const formRef = ref<FormInstance>()
const pricingRules = computed<FormRules>(() => ({
  model: [{ required: true, whitespace: true, message: i18ns.t('required'), trigger: 'blur' }],
  modelId: [
    {
      required: true,
      pattern: MODEL_ID_PATTERN,
      message: i18ns.t('ServerConfigView.invalidModelId'),
      trigger: 'blur',
    },
  ],
  pricingType: [{ required: true, message: i18ns.t('required'), trigger: 'change' }],
  supportedFormats: [{ required: true, message: i18ns.t('required'), trigger: 'change' }],
  ...Object.fromEntries(
    (pricing.value.pricingType === 'per-request'
      ? ['fixedPrice']
      : ['inputPrice', 'outputPrice']
    ).map((field) => [
      field,
      [{ type: 'number', required: true, min: 0, message: i18ns.t('required'), trigger: 'change' }],
    ]),
  ),
}))
const templates = ref<ModelPricingDto[]>([]),
  templatesLoading = ref(false)
const summarize = (p: ModelPricingItemDto) =>
  p.pricingType === 'per-request'
    ? `${p.fixedPrice ?? 0} ${i18ns.t('relay.pricingPerRequestUnit')}`
    : `${p.inputPrice} / ${p.outputPrice} ${i18ns.t('relay.pricingPerMillionUnit')}`
let loadVersion = 0
const load = async (nextPage = page.value) => {
  const version = ++loadVersion
  loading.value = true
  try {
    const data = await modelPricingApplicationService.list(!props.management, {
      page: nextPage,
      pageSize: pageSize.value,
      reviewStatus: status.value || undefined,
    })
    if (version !== loadVersion) return
    items.value = data.items
    total.value = data.total
    page.value = data.page
    loadError.value = false
  } catch (error) {
    if (version === loadVersion) {
      loadError.value = true
      showRequestErrorNotice(error, i18ns.t('relay.loadFailed'))
    }
  } finally {
    if (version === loadVersion) loading.value = false
  }
}
const refresh = () => {
  void load()
  emit('refresh')
}
const open = async (prefill?: Partial<ModelPricingItemDto>, text = '') => {
  if (saving.value) return
  reviewing.value = undefined
  pricing.value = { ...emptyPricing(), ...prefill }
  description.value = text
  reason.value = ''
  visible.value = true
  templatesLoading.value = true
  try {
    templates.value = await modelPricingService.getModelPricing()
  } catch (error) {
    showRequestErrorNotice(error, i18ns.t('relay.loadFailed'))
  } finally {
    templatesLoading.value = false
  }
}
const applyTemplate = (model: string) => {
  const template = templates.value.find((item) => item.model === model)
  if (!template) return
  const { model: name, modelId } = pricing.value
  pricing.value = {
    ...emptyPricing(),
    model: name,
    modelId,
    pricingType: template.pricingType,
    inputPrice: template.inputPrice,
    outputPrice: template.outputPrice,
    fixedPrice: template.fixedPrice ?? 0,
    cacheCreationMultiplier: template.cacheCreationMultiplier ?? 1.25,
    cacheReadMultiplier: template.cacheReadMultiplier ?? 0.1,
    supportedFormats: template.supportedFormats || pricing.value.supportedFormats,
  }
}
const openReview = (row: ModelPricingApplicationDto) => {
  if (saving.value) return
  reviewing.value = row
  pricing.value = { ...emptyPricing(), ...(row.finalPricing || row.proposedPricing) }
  reason.value = row.reviewReason || ''
  visible.value = true
}
const validPricing = () =>
  pricing.value.model.trim() &&
  MODEL_ID_PATTERN.test(pricing.value.modelId?.trim() || '') &&
  pricing.value.supportedFormats &&
  [
    pricing.value.inputPrice,
    pricing.value.outputPrice,
    pricing.value.cacheCreationMultiplier,
    pricing.value.cacheReadMultiplier,
    ...(pricing.value.pricingType === 'per-request' ? [pricing.value.fixedPrice] : []),
  ].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)
const submit = async (action?: 'approve' | 'reject') => {
  if (saving.value || readOnly.value) return
  if (
    action !== 'reject' &&
    formRef.value?.validate &&
    !(await formRef.value.validate().catch(() => false))
  )
    return
  if (action === 'reject' ? !reason.value.trim() : !validPricing())
    return ElMessage.error(i18ns.t('relay.pricingRequired'))
  if (saving.value) return
  saving.value = true
  try {
    if (action === 'approve' && props.beforeApprove && !(await props.beforeApprove())) return
    const payload = {
      ...pricing.value,
      model: pricing.value.model.trim(),
      modelId: pricing.value.modelId?.trim(),
    }
    if (props.management && reviewing.value && action) {
      await modelPricingApplicationService.review(reviewing.value.id, {
        action,
        ...(action === 'approve' ? { pricing: payload } : {}),
        reason: reason.value.trim() || undefined,
      })
      if (action === 'approve') emit('approved')
    } else
      await modelPricingApplicationService.create({
        pricing: payload,
        description: description.value.trim() || undefined,
      })
    visible.value = false
    ElMessage.success(i18ns.t('relay.pricingSubmitted'))
    await load(1)
  } catch (error) {
    showRequestErrorNotice(error, i18ns.t('operationFailed'))
  } finally {
    saving.value = false
  }
}
onMounted(() => {
  void load(1)
})
defineExpose({ open })
</script>

<style scoped>
.pricing-applications {
  margin-top: 20px;
}
.panel-heading,
.panel-toolbar,
.panel-footer {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.panel-heading {
  justify-content: space-between;
}
.panel-heading h3 {
  margin: 0;
  font-size: 17px;
}
.panel-heading p,
.muted {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  margin: 6px 0 0;
}
.panel-toolbar {
  margin-bottom: 16px;
}
.panel-toolbar :deep(.el-select) {
  width: 180px;
}
.panel-pagination {
  margin-top: 20px;
  overflow-x: auto;
}
.panel-footer {
  justify-content: flex-end;
}
.full-width {
  width: 100%;
}
</style>
