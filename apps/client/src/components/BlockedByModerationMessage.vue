<template>
  <Message
    icon="pi pi-exclamation-triangle"
    size="small"
    severity="warn"
    :title="
      secondPerson === true
        ? t('Moderation.he-was-blocked-explanation')
        : playBlocked === true
          ? t('Moderation.you-are-play-blocked-explanation')
          : t('Moderation.you-are-blocked-explanation')
    "
  >
    {{
      secondPerson === true
        ? t(playBlocked === true ? 'Moderation.he-is-play-blocked-message' : 'Moderation.he-is-blocked-message', [new Date(blockedByModerationUntil).toLocaleString()])
        : t(playBlocked === true ? 'Moderation.you-are-play-blocked-message' : 'Moderation.you-are-blocked-message', [new Date(blockedByModerationUntil).toLocaleString()])
    }}
    <div
      v-if="secondPerson !== true && settingsStore.blockedByModerationReason"
      class="grund"
    >
      {{ t('Moderation.reason', [settingsStore.blockedByModerationReason]) }}
    </div>
  </Message>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
import Message from 'primevue/message'
import { useSettingsStore } from '@/store/settings'

// Only the blocked player himself sees the reason of his block
const settingsStore = useSettingsStore()

// playBlocked: the block also keeps the player from playing (date then is the end of that block)
defineProps<{ blockedByModerationUntil: string; secondPerson?: boolean | null; playBlocked?: boolean | null }>()
</script>

<style scoped>
.grund {
  margin-top: 4px;
  font-weight: normal;
}
</style>
