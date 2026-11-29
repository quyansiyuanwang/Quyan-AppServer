<template>
  <div class="pricing-fields">
    <el-form-item :label="i18ns.t('relay.pricingModelName')" prop="model" required>
      <el-input v-model="model" maxlength="191" />
    </el-form-item>
    <el-form-item :label="i18ns.t('relay.pricingModelId')" prop="modelId" required>
      <el-input v-model="modelId" maxlength="191" />
    </el-form-item>
    <el-form-item :label="i18ns.t('relay.pricingTypeLabel')" prop="pricingType" required>
      <el-radio-group v-model="pricingType">
        <el-radio-button value="token-based">{{
          i18ns.t('relay.pricingTokenBased')
        }}</el-radio-button>
        <el-radio-button value="per-request">{{
          i18ns.t('relay.pricingPerRequest')
        }}</el-radio-button>
      </el-radio-group>
    </el-form-item>
    <template v-if="value.pricingType === 'token-based'">
      <el-form-item :label="i18ns.t('relay.pricingInputPrice')" prop="inputPrice" required>
        <el-input-number
          v-model="inputPrice"
          :min="0"
          :max="99999999.99"
          :precision="2"
          :step="0.01"
        />
      </el-form-item>
      <el-form-item :label="i18ns.t('relay.pricingOutputPrice')" prop="outputPrice" required>
        <el-input-number
          v-model="outputPrice"
          :min="0"
          :max="99999999.99"
          :precision="2"
          :step="0.01"
        />
      </el-form-item>
      <el-form-item :label="i18ns.t('relay.pricingCacheCreation')">
        <el-input-number
          v-model="cacheCreationMultiplier"
          :min="0"
          :max="100"
          :precision="2"
          :step="0.05"
        />
      </el-form-item>
      <el-form-item :label="i18ns.t('relay.pricingCacheRead')">
        <el-input-number
          v-model="cacheReadMultiplier"
          :min="0"
          :max="100"
          :precision="2"
          :step="0.05"
        />
      </el-form-item>
    </template>
    <el-form-item v-else :label="i18ns.t('relay.pricingFixedPrice')" prop="fixedPrice" required>
      <el-input-number
        v-model="fixedPrice"
        :min="0"
        :max="999999.9999"
        :precision="4"
        :step="0.01"
      />
    </el-form-item>
    <el-form-item :label="i18ns.t('relay.allowedFormats')" prop="supportedFormats" required>
      <el-checkbox-group v-model="formats">
        <el-checkbox v-for="format in RELAY_REQUEST_FORMATS" :key="format" :value="format">{{
          format
        }}</el-checkbox>
      </el-checkbox-group>
    </el-form-item>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { RELAY_REQUEST_FORMATS } from '@quyan/shared'
import { i18ns } from '@/locales'
import type { ModelPricingItemDto } from '@/client/types.gen'
const value = defineModel<ModelPricingItemDto>('value', { required: true })
const field = <K extends keyof ModelPricingItemDto>(key: K) =>
  computed({
    get: () => value.value[key],
    set: (next: ModelPricingItemDto[K]) => {
      value.value = { ...value.value, [key]: next }
    },
  })
const model = field('model'),
  modelId = field('modelId'),
  pricingType = field('pricingType'),
  inputPrice = field('inputPrice'),
  outputPrice = field('outputPrice'),
  cacheCreationMultiplier = field('cacheCreationMultiplier'),
  cacheReadMultiplier = field('cacheReadMultiplier'),
  fixedPrice = field('fixedPrice')
const formats = computed({
  get: () => value.value.supportedFormats?.split(',').filter(Boolean) || [],
  set: (formats: string[]) => {
    value.value = { ...value.value, supportedFormats: formats.join(',') }
  },
})
</script>

<style scoped>
.pricing-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 20px;
}
.pricing-fields :deep(.el-form-item) {
  min-width: 0;
}
.pricing-fields :deep(.el-checkbox-group) {
  display: flex;
  flex-wrap: wrap;
}
@media (max-width: 768px) {
  .pricing-fields {
    grid-template-columns: 1fr;
  }
}
</style>
