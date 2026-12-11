<template>
  <Button
    v-if="username !== loggedInUser"
    size="small"
    outlined
    :severity="ignored ? 'secondary' : 'danger'"
    :label="ignored ? t('Ignore.show') : t('Ignore.hide')"
    :icon="ignored ? 'pi pi-eye' : 'pi pi-eye-slash'"
    :title="t('Ignore.explanation')"
    @click="messagesStore.setIgnored(username, !ignored)"
  />
</template>

<script setup lang="ts">
// Hides a user for me: his messages are hidden, he can no longer start a chat with me or send me a friend request
import Button from 'primevue/button'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMessagesStore } from '@/store/messages'
import { username as loggedInUser } from '@/services/useUser'

const props = defineProps<{ username: string }>()
const { t } = useI18n()
const messagesStore = useMessagesStore()
const ignored = computed(() => messagesStore.ignoredUsers.includes(props.username))
</script>
