<template>
  <div class="channel-model-discovery">
    <div class="discovery-toolbar">
      <el-button size="small" :loading="loading" @click="emit('probe')">{{
        i18ns.t('relay.discoverModels')
      }}</el-button
      ><span v-if="models.length">{{
        i18ns.t('relay.discoveredModelCount', { count: models.length })
      }}</span>
    </div>
    <template v-if="models.length">
      <el-input v-model="search" clearable :placeholder="i18ns.t('relay.pricingSearchModels')" />
      <div class="discovery-toolbar">
        <el-button size="small" @click="selectMatched">{{
          i18ns.t('relay.pricingSelectMatched')
        }}</el-button
        ><el-button size="small" @click="emit('update:selected', [])">{{
          i18ns.t('relay.timeRuleClear')
        }}</el-button
        ><el-button size="small" type="success" :disabled="!selected.length" @click="emit('add')"
          >{{ i18ns.t('relay.addMatchedModels') }} ({{ selected.length }})</el-button
        >
      </div>
      <div class="discovery-results">
        <div v-for="model in filtered" :key="model.id" class="discovery-row">
          <el-checkbox
            :model-value="selected.includes(model.pricingModel || model.id)"
            :disabled="!model.matched"
            @change="(checked: unknown) => toggle(model.pricingModel || model.id, Boolean(checked))"
            ><span>{{ model.id }}</span></el-checkbox
          >
          <el-tag v-if="model.matched" size="small" type="success">{{ model.pricingModel }}</el-tag
          ><template v-else
            ><el-tag size="small" type="info">{{ i18ns.t('relay.unmatchedModel') }}</el-tag
            ><el-button
              v-if="allowApplication"
              size="small"
              link
              type="primary"
              @click="emit('apply-pricing', model.id)"
              >{{ i18ns.t('relay.applyModelPricing') }}</el-button
            ></template
          >
        </div>
      </div>
    </template>
  </div>
</template>
<script setup lang="ts">
import { computed, ref } from 'vue'
import { i18ns } from '@/locales'
import type { RelayChannelUpstreamModelDto } from '@/client/types.gen'
const props = defineProps<{
  loading: boolean
  models: RelayChannelUpstreamModelDto[]
  selected: string[]
  allowApplication?: boolean
}>()
const emit = defineEmits<{
  probe: []
  add: []
  'update:selected': [value: string[]]
  'apply-pricing': [model: string]
}>()
const search = ref('')
const filtered = computed(() =>
  props.models.filter((model) =>
    `${model.id} ${model.pricingModel || ''}`.toLowerCase().includes(search.value.toLowerCase()),
  ),
)
const selectMatched = () =>
  emit('update:selected', [
    ...new Set([
      ...props.selected,
      ...filtered.value
        .filter((model) => model.matched)
        .map((model) => model.pricingModel || model.id),
    ]),
  ])
const toggle = (model: string, checked: boolean) =>
  emit(
    'update:selected',
    checked
      ? [...new Set([...props.selected, model])]
      : props.selected.filter((item) => item !== model),
  )
</script>
<style scoped>
.channel-model-discovery {
  width: 100%;
  margin-top: 10px;
}
.discovery-toolbar,
.discovery-row {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.discovery-toolbar {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.discovery-results {
  max-height: 280px;
  overflow-y: auto;
  padding: 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-fill-color-light);
}
.discovery-row:last-child {
  margin-bottom: 0;
}
.discovery-row :deep(.el-checkbox) {
  height: auto;
  min-height: 28px;
  margin: 0;
  max-width: 100%;
}
.discovery-row :deep(.el-checkbox__label) {
  overflow-wrap: anywhere;
  white-space: normal;
}
.channel-model-discovery > .el-input {
  margin-bottom: 12px;
}
</style>
