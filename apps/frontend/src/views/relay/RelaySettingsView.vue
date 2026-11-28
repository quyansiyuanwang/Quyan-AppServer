<template>
  <div class="relay-settings-view">
    <RelaySettingsPageDesktop v-if="isDesktop" />
    <RelaySettingsPageMobile v-else />
    <ModelPricingApplicationsPanel
      v-if="canReadPricingApplications"
      management
      :before-approve="state.beforeApproveModelPricing"
      @approved="state.refreshApprovedModelPricing"
    />
    <RelaySettingsChannelDialogs />
    <RelayChannelBatchEditDialog />
    <RelayChannelModelBatchDialog />
    <RelaySettingsTimeRuleDialog />
  </div>
</template>

<script setup lang="ts">
import { computed, provide } from 'vue'
import { Permission } from '@/constant/permission'
import { usePermissionStore } from '@/stores/permissionStore'
import ModelPricingApplicationsPanel from '@/components/relay/ModelPricingApplicationsPanel.vue'
import RelaySettingsChannelDialogs from './relay-settings/components/RelaySettingsChannelDialogs.vue'
import RelayChannelBatchEditDialog from './relay-settings/components/RelayChannelBatchEditDialog.vue'
import RelayChannelModelBatchDialog from './relay-settings/components/RelayChannelModelBatchDialog.vue'
import RelaySettingsPageDesktop from './relay-settings/components/RelaySettingsPageDesktop.vue'
import RelaySettingsPageMobile from './relay-settings/components/RelaySettingsPageMobile.vue'
import RelaySettingsTimeRuleDialog from './relay-settings/components/RelaySettingsTimeRuleDialog.vue'
import { relaySettingsManagementContextKey } from './relay-settings/context'
import { useRelaySettingsManagement } from './relay-settings/useRelaySettingsManagement'
import './relay-settings/relay-settings.scss'

const state = useRelaySettingsManagement()
const permissionStore = usePermissionStore()
const canReadPricingApplications = computed(() =>
  permissionStore.hasPermission(Permission.MODEL_PRICING_READ),
)

provide(relaySettingsManagementContextKey, state)

const { isDesktop } = state
</script>
