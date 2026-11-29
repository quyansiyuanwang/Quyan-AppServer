<template>
  <el-drawer
    v-model="open"
    direction="rtl"
    :size="isDesktop ? 'min(1120px, calc(100vw - 64px))' : '100%'"
    :title="title"
    class="relay-channel-editor-drawer"
    destroy-on-close
  >
    <el-form
      ref="formRef"
      :model="editorForm"
      :rules="rules"
      :label-position="isDesktop ? 'right' : 'top'"
      label-width="180px"
      class="standalone-form"
      scroll-to-error
      :disabled="submitting"
    >
      <el-alert
        v-if="submitMode === 'change'"
        type="info"
        :closable="false"
        :title="i18ns.t('relay.changeRequestReviewOnly')"
        class="mb-4"
      />
      <el-form-item :label="i18ns.t('relay.channelName')" prop="name"
        ><el-input
          v-model="editorForm.name"
          :placeholder="i18ns.t('relay.channelNamePlaceholder')"
          maxlength="100"
      /></el-form-item>
      <el-divider data-section="formats" content-position="left">{{
        i18ns.t('relay.pricingConnection')
      }}</el-divider>
      <el-form-item :label="i18ns.t('relay.allowedFormats')" prop="formats">
        <el-checkbox-group v-model="editorForm.formats"
          ><el-checkbox value="openai-chat-completions">{{
            i18ns.t('relay.formatOpenAIChatCompletions')
          }}</el-checkbox
          ><el-checkbox value="openai-responses">{{
            i18ns.t('relay.formatOpenAIResponses')
          }}</el-checkbox
          ><el-checkbox value="anthropic">{{ i18ns.t('relay.formatAnthropic') }}</el-checkbox
          ><el-checkbox value="gemini">{{
            i18ns.t('relay.formatGemini')
          }}</el-checkbox></el-checkbox-group
        >
      </el-form-item>
      <div data-section="upstreams">
        <section v-for="format in upstreamFormats" :key="format" class="upstream-card">
          <h3>{{ format.toUpperCase() }}</h3>
          <el-form-item :label="`${format.toUpperCase()} URL`" :prop="`urls.${format}`"
            ><el-input v-model="editorForm.urls[format]" :placeholder="urlPlaceholders[format]"
          /></el-form-item>
          <el-form-item :label="i18ns.t('relay.apiKey')" :prop="`keys.${format}`"
            ><div class="full-width">
              <el-input
                v-model="editorForm.keys[format]"
                type="password"
                show-password
                :placeholder="
                  editorForm.hasKeys[format]
                    ? i18ns.t('relay.apiKeyReplacePlaceholder')
                    : i18ns.t('relay.apiKeyNewPlaceholder')
                "
                @update:model-value="markKeyTouched(format)"
              />
              <div v-if="editorForm.hasKeys[format]" class="hint">
                {{ i18ns.t('relay.credentialRetainHelp') }}
              </div>
              <ChannelModelDiscovery
                v-if="mode === 'provider'"
                :loading="probeLoading[format]"
                :models="probeResults[format]"
                :selected="selectedProbeModels[format]"
                allow-application
                @probe="emit('probe', format)"
                @add="emit('add-probe-models', format)"
                @update:selected="emit('update-probe-selection', format, $event)"
                @apply-pricing="emit('apply-pricing', $event, format)"
              /></div
          ></el-form-item>
        </section>
      </div>
      <el-divider content-position="left">{{
        i18ns.t('relay.formatAndModelRestrictions')
      }}</el-divider>
      <el-form-item :label="i18ns.t('relay.allowedModelsChannel')"
        ><div class="full-width">
          <el-switch
            v-if="mode === 'management'"
            v-model="editorForm.restrictModels"
            :active-text="i18ns.t('relay.restrictModels')"
            :inactive-text="i18ns.t('relay.allowAllModels')"
            class="model-toggle"
          />
          <el-select
            v-if="mode === 'provider' || editorForm.restrictModels"
            v-model="editorForm.allowedModels"
            multiple
            filterable
            collapse-tags
            collapse-tags-tooltip
            :max-collapse-tags="4"
            :allow-create="mode === 'management'"
            :placeholder="i18ns.t('relay.allowedModelsManualPlaceholder')"
            class="full-width"
            ><el-option
              v-for="option in modelOptions"
              :key="option.value"
              :label="option.label"
              :value="option.value"
              :disabled="option.disabled"
              ><div class="model-option">
                <span>{{ option.label }}</span
                ><small>{{ option.detail }}</small>
              </div></el-option
            ></el-select
          >
          <div v-if="mode === 'provider'" class="model-toolbar">
            <el-button size="small" @click="emit('refresh-models')">{{
              i18ns.t('relay.pricingRefresh')
            }}</el-button
            ><el-button size="small" link type="primary" @click="emit('apply-pricing')">{{
              i18ns.t('relay.applyModelPricing')
            }}</el-button>
          </div>
          <div class="hint">{{ i18ns.t('relay.allowedModelsChannelHelp') }}</div>
        </div></el-form-item
      >
      <slot name="management-sections" />
      <el-divider data-section="parameters" content-position="left">{{
        i18ns.t('relay.channelSettings')
      }}</el-divider>
      <el-form-item :label="i18ns.t('relay.channelMultiplier')"
        ><el-input-number
          v-model="editorForm.multiplier"
          :min="0.000001"
          :step="0.000001"
          :precision="6"
        /><span class="hint inline-hint">{{
          i18ns.t('relay.channelMultiplierHelp')
        }}</span></el-form-item
      >
      <el-form-item :label="i18ns.t('relay.inputTokensIncludeCacheRead')"
        ><el-switch v-model="editorForm.inputTokensIncludeCacheRead" />
        <div class="hint">{{ i18ns.t('relay.inputTokensIncludeCacheReadHelp') }}</div></el-form-item
      >
      <el-divider data-section="providers" content-position="left">{{
        i18ns.t('relay.providers')
      }}</el-divider>
      <el-alert
        type="warning"
        :closable="false"
        :title="i18ns.t('relay.providerCommissionWarning')"
        class="mb-3"
      />
      <RelayProviderShareEditor
        :providers="editorForm.providers"
        @update:providers="emit('update-providers', $event)"
      />
      <el-collapse v-model="advanced" class="advanced-rules"
        ><el-collapse-item name="rules"
          ><template #title
            >{{ i18ns.t('relay.pricingAdvancedRules') }}
            <el-tag v-if="advancedCount" size="small">{{ advancedCount }}</el-tag></template
          >
          <el-divider data-section="mapping" content-position="left">{{
            i18ns.t('relay.modelMappingSection')
          }}</el-divider
          ><ModelMappingEditor
            v-model="mapping"
            :available-models="modelOptions.map((option) => option.value)"
          />
          <ChannelMultiplierRulesEditor
            v-model:time-rules="editorForm.timePeriodMultipliers"
            v-model:context-rules="editorForm.contextLengthMultipliers"
          /> </el-collapse-item
      ></el-collapse>
    </el-form>
    <template #footer
      ><div class="relay-channel-editor-drawer__footer">
        <el-button @click="close">{{ i18ns.t('cancel') }}</el-button
        ><el-button type="primary" :loading="submitting" @click="save">{{
          i18ns.t(
            submitMode === 'change'
              ? 'relay.submitChangeRequest'
              : mode === 'provider'
                ? 'relay.submitChannel'
                : 'save',
          )
        }}</el-button>
      </div></template
    >
  </el-drawer>
</template>

<script setup lang="ts">
import ModelMappingEditor from '@/components/relay/ModelMappingEditor.vue'
import ChannelMultiplierRulesEditor from '@/components/relay/ChannelMultiplierRulesEditor.vue'
import ChannelModelDiscovery from '@/components/relay/ChannelModelDiscovery.vue'
import { computed, ref, watch, type PropType } from 'vue'
import type { FormInstance, FormRules } from 'element-plus'
import type { RelayConfiguredRequestFormat, RelayUpstreamFormat } from '@quyan/shared'
import { i18ns } from '@/locales'
import { usePageDevice } from '@/composables/usePageDevice'
import RelayProviderShareEditor from './RelayProviderShareEditor.vue'
import type {
  RelayChannelProviderConfigRequest,
  RelayChannelUpstreamModelDto,
  TimePeriodMultiplierRule,
  ContextLengthMultiplierRule,
} from '@/client/types.gen'

export type StandaloneChannelFormState = {
  name: string
  formats: RelayConfiguredRequestFormat[]
  urls: Record<RelayUpstreamFormat, string>
  keys: Record<RelayUpstreamFormat, string>
  hasKeys: Record<RelayUpstreamFormat, boolean>
  keyTouched?: Record<RelayUpstreamFormat, boolean>
  multiplier: number
  inputTokensIncludeCacheRead: boolean
  allowedModels: string[]
  restrictModels?: boolean
  providers: RelayChannelProviderConfigRequest[]
  mappings: Array<{ source: string; target: string }>
  timePeriodMultipliers: TimePeriodMultiplierRule[]
  contextLengthMultipliers: ContextLengthMultiplierRule[]
}

type UpstreamFormat = RelayUpstreamFormat

const props = defineProps({
  modelValue: { type: Boolean, required: true },
  form: { type: Object as PropType<StandaloneChannelFormState>, required: true },
  mode: { type: String as PropType<'management' | 'provider'>, required: true },
  submitMode: { type: String as PropType<'submit' | 'change'>, default: 'submit' },
  submitting: { type: Boolean, default: false },
  modelOptions: {
    type: Array as PropType<
      Array<{ label: string; value: string; disabled?: boolean; detail?: string }>
    >,
    default: () => [],
  },
  probeLoading: {
    type: Object as PropType<Record<'openai' | 'anthropic' | 'gemini', boolean>>,
    default: () => ({ openai: false, anthropic: false, gemini: false }),
  },
  probeResults: {
    type: Object as PropType<
      Record<'openai' | 'anthropic' | 'gemini', RelayChannelUpstreamModelDto[]>
    >,
    default: () => ({ openai: [], anthropic: [], gemini: [] }),
  },
  selectedProbeModels: {
    type: Object as PropType<Record<'openai' | 'anthropic' | 'gemini', string[]>>,
    default: () => ({ openai: [], anthropic: [], gemini: [] }),
  },
})
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  save: []
  probe: [format: 'openai' | 'anthropic' | 'gemini']
  'add-probe-models': [format: 'openai' | 'anthropic' | 'gemini']
  'update-providers': [value: RelayChannelProviderConfigRequest[]]
  'add-time-rule': []
  'add-context-rule': []
  'key-touched': [format: 'openai' | 'anthropic' | 'gemini']
  'apply-pricing': [model?: string, format?: RelayUpstreamFormat]
  'update-probe-selection': [format: RelayUpstreamFormat, models: string[]]
  'refresh-models': []
}>()
const { isDesktop } = usePageDevice()
const open = computed({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value),
})
const editorForm = computed(() => props.form)
const upstreamFormats = computed<UpstreamFormat[]>(
  () =>
    Array.from(
      new Set(
        editorForm.value.formats.map((format) =>
          format.startsWith('openai-') ? 'openai' : format,
        ),
      ),
    ) as UpstreamFormat[],
)
const title = computed(() =>
  props.mode === 'provider'
    ? props.submitMode === 'change'
      ? i18ns.t('relay.submitChangeRequest')
      : i18ns.t('relay.submitChannel')
    : i18ns.t('relay.editChannel'),
)
const modelOptions = computed(() => props.modelOptions)
const close = () => emit('update:modelValue', false)
const markKeyTouched = (format: 'openai' | 'anthropic' | 'gemini') => emit('key-touched', format)
const formRef = ref<FormInstance>()
const advanced = ref<string[]>([])
const mapping = computed({
  get: () =>
    Object.fromEntries(editorForm.value.mappings.map((item) => [item.source, item.target])),
  set: (value: Record<string, string>) => {
    editorForm.value.mappings = Object.entries(value).map(([source, target]) => ({
      source,
      target,
    }))
  },
})
const advancedCount = computed(
  () =>
    editorForm.value.mappings.length +
    editorForm.value.timePeriodMultipliers.length +
    editorForm.value.contextLengthMultipliers.length,
)
const rules = computed<FormRules>(() => ({
  name: [{ required: true, whitespace: true, message: i18ns.t('required'), trigger: 'blur' }],
  formats: [
    { type: 'array', required: true, min: 1, message: i18ns.t('required'), trigger: 'change' },
  ],
  ...Object.fromEntries(
    upstreamFormats.value.flatMap((format) => [
      [
        `urls.${format}`,
        [{ required: true, whitespace: true, message: i18ns.t('required'), trigger: 'blur' }],
      ],
      [
        `keys.${format}`,
        [
          {
            validator: (_rule: unknown, value: string, done: (error?: Error) => void) =>
              done(
                value?.trim() || editorForm.value.hasKeys[format]
                  ? undefined
                  : new Error(i18ns.t('required')),
              ),
            trigger: 'blur',
          },
        ],
      ],
    ]),
  ),
}))
const urlPlaceholders: Record<RelayUpstreamFormat, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com',
}
const save = async () => {
  if (await formRef.value?.validate().catch(() => false)) emit('save')
}
watch(
  open,
  (value) => {
    if (value) advanced.value = advancedCount.value ? ['rules'] : []
  },
  { immediate: true },
)
defineExpose({ validate: () => formRef.value?.validate() })
</script>

<style scoped lang="scss">
.standalone-form {
  padding: 0 8px;
}
.full-width {
  width: 100%;
}
.upstream-card {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 10px;
  padding: 16px;
  margin-bottom: 16px;
  background: var(--el-fill-color-extra-light);
}
.upstream-card h3 {
  margin: 0 0 16px;
  font-size: 13px;
  letter-spacing: 0.06em;
  color: var(--el-text-color-secondary);
}
.hint {
  margin-top: 6px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
}
.inline-hint {
  margin-inline-start: 12px;
}
.model-toggle {
  display: block;
  margin-bottom: 10px;
}
.model-toolbar {
  display: flex;
  gap: 10px;
  margin-top: 10px;
}
.model-option {
  display: flex;
  justify-content: space-between;
  gap: 16px;
}
.model-option small {
  color: var(--el-text-color-secondary);
}
.advanced-rules {
  margin-top: 24px;
}
.advanced-rules :deep(.el-collapse-item__header) {
  gap: 12px;
  font-weight: 600;
}
.relay-channel-editor-drawer__footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
@media (max-width: 768px) {
  .standalone-form {
    padding: 0;
  }
  .upstream-card {
    padding: 12px;
  }
  .inline-hint {
    margin-inline-start: 0;
  }
}
</style>
