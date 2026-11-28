<template>
  <div class="channel-rules">
    <el-divider data-section="time-rules" content-position="left">{{
      i18ns.t('relay.timeRules')
    }}</el-divider>
    <el-button size="small" @click="editTime()">{{ i18ns.t('relay.timeRuleAdd') }}</el-button>
    <div v-for="(rule, index) in timeRules" :key="index" class="rule-card">
      <div>
        <strong>{{ rule.name }}</strong>
        <p>
          {{ rule.holidayMode === 'only' ? '' : formatDays(rule.dayOfWeek) }} ·
          {{ i18ns.t(`relay.holidayMode_${rule.holidayMode || 'ignore'}`) }} ·
          {{ rule.allDay ? i18ns.t('relay.timeRuleAllDay') : `${rule.startTime}–${rule.endTime}` }}
        </p>
      </div>
      <el-tag>{{ rule.multiplier }}×</el-tag
      ><el-switch v-model="rule.enabled" :aria-label="i18ns.t('relay.timeRuleEnabled')" />
      <el-button size="small" @click="editTime(index)">{{ i18ns.t('edit') }}</el-button
      ><el-button
        size="small"
        type="danger"
        @click="
          emit(
            'update:timeRules',
            timeRules.filter((_, i) => i !== index),
          )
        "
        >{{ i18ns.t('delete') }}</el-button
      >
    </div>
    <el-divider data-section="context-rules" content-position="left">{{
      i18ns.t('relay.contextRules')
    }}</el-divider>
    <div class="rule-toolbar">
      <el-button size="small" @click="addContext()">{{ i18ns.t('relay.contextRuleAdd') }}</el-button
      ><span>{{ i18ns.t('relay.contextRuleQuickAdd') }}</span
      ><el-button
        v-for="preset in contextPresets"
        :key="preset.minTokens"
        size="small"
        :disabled="contextRules.some((rule) => rule.minTokens === preset.minTokens)"
        @click="addContext(preset)"
        >{{ preset.name }}</el-button
      >
    </div>
    <div v-for="(rule, index) in contextRules" :key="index" class="context-card">
      <el-input
        v-model="rule.name"
        :placeholder="i18ns.t('relay.contextRuleName')"
        :aria-label="i18ns.t('relay.contextRuleName')"
        maxlength="100"
      />
      <label
        >{{ i18ns.t('relay.contextRuleMinTokens')
        }}<el-input-number
          v-model="rule.minTokens"
          :min="0"
          :max="10000000"
          :precision="0"
          :step="1000"
      /></label>
      <label
        >{{ i18ns.t('relay.contextRuleMultiplier')
        }}<el-input-number
          v-model="rule.multiplier"
          :min="0.01"
          :max="100"
          :precision="6"
          :step="0.01"
      /></label>
      <el-switch v-model="rule.enabled" :aria-label="i18ns.t('relay.timeRuleEnabled')" /><el-button
        size="small"
        type="danger"
        @click="
          emit(
            'update:contextRules',
            contextRules.filter((_, i) => i !== index),
          )
        "
        >{{ i18ns.t('delete') }}</el-button
      >
    </div>
    <el-dialog
      v-model="timeVisible"
      :title="i18ns.t(editIndex < 0 ? 'relay.timeRuleAdd' : 'relay.timeRuleEdit')"
      width="min(480px, calc(100vw - 24px))"
      append-to-body
      :close-on-click-modal="false"
    >
      <el-form label-position="top">
        <el-form-item :label="i18ns.t('relay.timeRuleName')" required
          ><el-input v-model="draft.name" maxlength="100"
        /></el-form-item>
        <HolidayRuleFields
          v-model:holiday-mode="draft.holidayMode"
          v-model:all-day="draft.allDay"
        />
        <el-form-item v-if="draft.holidayMode !== 'only'" :label="i18ns.t('relay.timeRuleDays')"
          ><el-checkbox-group v-model="days"
            ><el-checkbox v-for="(key, index) in dayKeys" :key="key" :value="index + 1">{{
              i18ns.t(key)
            }}</el-checkbox></el-checkbox-group
          >
          <div class="rule-toolbar">
            <el-button size="small" @click="days = [1, 2, 3, 4, 5, 6, 7]">{{
              i18ns.t('relay.timeRuleSelectAll')
            }}</el-button
            ><el-button size="small" @click="days = []">{{
              i18ns.t('relay.timeRuleClear')
            }}</el-button>
          </div></el-form-item
        >
        <el-form-item v-if="!draft.allDay" :label="i18ns.t('relay.timeRuleTimeRange')" required
          ><el-time-picker
            v-model="range"
            is-range
            value-format="HH:mm"
            format="HH:mm"
            :clearable="false"
        /></el-form-item>
        <el-form-item :label="i18ns.t('relay.timeRuleMultiplier')"
          ><el-input-number
            v-model="draft.multiplier"
            :min="0.01"
            :max="100"
            :step="0.01"
            :precision="6"
        /></el-form-item>
        <el-form-item :label="i18ns.t('relay.timeRuleEnabled')"
          ><el-switch v-model="draft.enabled"
        /></el-form-item>
      </el-form>
      <template #footer
        ><el-button @click="timeVisible = false">{{ i18ns.t('cancel') }}</el-button
        ><el-button type="primary" @click="saveTime">{{ i18ns.t('confirm') }}</el-button></template
      >
    </el-dialog>
  </div>
</template>
<script setup lang="ts">
import { reactive, ref } from 'vue'
import { i18ns } from '@/locales'
import { ElMessage } from '@/utils/elementPlusRuntime'
import HolidayRuleFields from './HolidayRuleFields.vue'
import type { TimePeriodMultiplierRule, ContextLengthMultiplierRule } from '@/client/types.gen'
const props = defineProps<{
  timeRules: TimePeriodMultiplierRule[]
  contextRules: ContextLengthMultiplierRule[]
}>()
const emit = defineEmits<{
  'update:timeRules': [value: TimePeriodMultiplierRule[]]
  'update:contextRules': [value: ContextLengthMultiplierRule[]]
}>()
const contextPresets = [
  { name: '128K', minTokens: 128_000 },
  { name: '256K', minTokens: 256_000 },
  { name: '512K', minTokens: 512_000 },
  { name: '1M', minTokens: 1_024_000 },
]
const dayKeys = [
  'relay.dayMon',
  'relay.dayTue',
  'relay.dayWed',
  'relay.dayThu',
  'relay.dayFri',
  'relay.daySat',
  'relay.daySun',
] as const
const formatDays = (value: string) =>
  value
    .split(',')
    .filter(Boolean)
    .map((day) => {
      const key = dayKeys[Number(day) - 1]
      return key ? i18ns.t(key) : day
    })
    .join(', ')
const timeVisible = ref(false),
  editIndex = ref(-1),
  days = ref<number[]>([]),
  range = ref<[string, string]>(['00:00', '23:59'])
const draft = reactive<TimePeriodMultiplierRule>({
  name: '',
  enabled: true,
  dayOfWeek: '',
  startTime: '00:00',
  endTime: '23:59',
  multiplier: 1,
  holidayMode: 'ignore',
  allDay: false,
})
const editTime = (index = -1) => {
  editIndex.value = index
  Object.assign(
    draft,
    { name: '', enabled: true, multiplier: 1, holidayMode: 'ignore', allDay: false },
    index >= 0 ? props.timeRules[index] : {},
  )
  days.value = index >= 0 ? draft.dayOfWeek.split(',').filter(Boolean).map(Number) : [1, 2, 3, 4, 5]
  range.value = index >= 0 ? [draft.startTime, draft.endTime] : ['00:00', '23:59']
  timeVisible.value = true
}
const saveTime = () => {
  if (!draft.name.trim() || !Number.isFinite(draft.multiplier))
    return ElMessage.error(i18ns.t('required'))
  if (
    !draft.allDay &&
    (!range.value?.[0] || !range.value?.[1] || range.value[0] === range.value[1])
  )
    return ElMessage.error(i18ns.t('relay.timeRuleSameStartEnd'))
  const rule = {
    ...draft,
    name: draft.name.trim(),
    dayOfWeek: draft.holidayMode === 'only' ? '' : [...days.value].sort().join(','),
    startTime: draft.allDay ? '00:00' : range.value[0],
    endTime: draft.allDay ? '00:00' : range.value[1],
  }
  const rules = [...props.timeRules]
  if (editIndex.value < 0) rules.push(rule)
  else rules[editIndex.value] = rule
  emit('update:timeRules', rules)
  timeVisible.value = false
}
const addContext = (preset?: { name: string; minTokens: number }) => {
  if (preset && props.contextRules.some((rule) => rule.minTokens === preset.minTokens)) return
  emit(
    'update:contextRules',
    [
      ...props.contextRules,
      { name: preset?.name || '', minTokens: preset?.minTokens || 0, multiplier: 1, enabled: true },
    ].sort((a, b) => a.minTokens - b.minTokens),
  )
}
</script>
<style scoped>
.channel-rules {
  width: 100%;
}
.rule-toolbar,
.rule-card,
.context-card {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
}
.rule-toolbar {
  margin: 10px 0;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.rule-card,
.context-card {
  margin-top: 12px;
  padding: 14px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
}
.rule-card > div:first-child {
  flex: 1;
  min-width: 160px;
}
.rule-card p {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin: 6px 0 0;
}
.context-card > .el-input {
  flex: 1;
  min-width: 140px;
}
.context-card label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
}
@media (max-width: 768px) {
  .context-card {
    align-items: stretch;
  }
  .context-card > .el-input,
  .context-card label {
    width: 100%;
  }
  .context-card :deep(.el-input-number) {
    width: 100%;
  }
}
</style>
