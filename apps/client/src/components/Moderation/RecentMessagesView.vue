<template>
  <div class="letzte">
    <p class="leise">{{ t('Moderation.letzte.hinweis', { tage: 14 }) }}</p>
    <p
      v-if="laedt"
      class="leise"
    >
      {{ t('Moderation.kontext.laedt') }}
    </p>
    <p
      v-else-if="liste == null || liste.messages.length === 0"
      class="leise"
    >
      {{ t('Moderation.letzte.leer') }}
    </p>
    <ol
      v-else
      class="nachrichten"
    >
      <li
        v-for="m in liste.messages"
        :key="m.id"
      >
        <div class="zeile">
          <span class="zeit">{{ zeit(m.created) }}</span>
          <span class="ort">{{ ort(m.place) }}</span>
          <span class="text">{{ m.body }}</span>
        </div>
        <button
          type="button"
          class="umfeld-knopf"
          @click="umschalten(m.id)"
        >
          <i :class="offen.has(m.id) ? 'pi pi-chevron-up' : 'pi pi-comments'" />
          {{ offen.has(m.id) ? t('Moderation.kontext.ausblenden') : t('Moderation.letzte.umfeld') }}
        </button>
        <ReportContextView
          v-if="offen.has(m.id)"
          :report-i-d="reportID"
          :message-i-d="m.id"
          :username="username"
        />
      </li>
    </ol>
    <p
      v-if="liste?.more"
      class="leise mehr"
    >
      {{ t('Moderation.letzte.mehr') }}
    </p>
  </div>
</template>

<script setup lang="ts">
// Meldung aus dem Profil (ohne gemeldete Nachricht): die letzten Nachrichten des Spielers in öffentlichen
// Chats, Warteräumen und Partie-Chats aus den 14 Tagen vor der Meldung. Private Chats liefert der Server nie.
import { onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { injectStrict, SocketKey } from '@/services/injections'
import ReportContextView from './ReportContextView.vue'
import type { RecentMessages, ReportContextPlace } from '@/../../server/src/sharedTypes/typesReports'

const props = defineProps<{ reportID: number; username: string }>()
const { t } = useI18n()
const socket = injectStrict(SocketKey)

const laedt = ref(true)
const liste = ref<RecentMessages | null>(null)

onMounted(async () => {
  const res = await socket.emitWithAck(5000, 'moderation:recentMessages', props.reportID)
  if (res.status === 200 && res.data != null) liste.value = res.data
  laedt.value = false
})

const offen = reactive(new Set<number>())
function umschalten(id: number) {
  if (offen.has(id)) offen.delete(id)
  else offen.add(id)
}

function ort(p: ReportContextPlace) {
  if (p.type === 'game') return t('Moderation.kontext.partie', { nr: p.gameID })
  if (p.type === 'waiting') return t('Moderation.kontext.warteraum')
  if (p.type === 'channel') return t('Moderation.kontext.kanal', { name: p.channel })
  return ''
}

const zeit = (d: string) => new Date(d).toLocaleString(undefined, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
</script>

<style scoped>
.letzte {
  margin: 6px 0 2px 0;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--p-content-hover-background);
  font-size: small;
}
.leise {
  margin: 0 0 4px 0;
  opacity: 0.7;
}
.mehr {
  font-style: italic;
}
.nachrichten {
  list-style: none;
  margin: 0;
  padding: 0;
}
.nachrichten li + li {
  margin-top: 6px;
}
.zeile {
  display: grid;
  grid-template-columns: auto auto 1fr;
  gap: 8px;
  overflow-wrap: anywhere;
}
.zeit,
.ort {
  opacity: 0.6;
  white-space: nowrap;
}
.text {
  white-space: pre-line;
}
.umfeld-knopf {
  margin-top: 2px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--p-primary-color);
  font-size: small;
  cursor: pointer;
}
.umfeld-knopf i {
  font-size: 0.85em;
  margin-right: 3px;
}
</style>
