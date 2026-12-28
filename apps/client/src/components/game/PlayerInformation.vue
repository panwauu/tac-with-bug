<template>
  <div
    v-for="(player, index) in miscState.players"
    :key="`playerNameCards-${String(index)}`"
  >
    <h2
      :class="`posAbsolute playerName ${profileClickable(Number(index)) ? 'clickable' : ''}`"
      :style="positionStyles.stylePositionNames?.[rotateIndex(Number(index))]"
      @click="showProfile($event, Number(index))"
    >
      {{ player.name }}
    </h2>
    <div
      :class="`posAbsolute playerCards${
        player.narrFlag[0] === true && player.narrFlag[1] === false
          ? ' narrAnimation' + rotateIndex(Number(index)).toString() + (miscState.players.length === 6 ? (positionStyles.turned ? '-6_turned' : '-6') : '')
          : ''
      }`"
      :style="positionStyles.stylePositionCards?.[rotateIndex(Number(index))]"
    >
      <template v-if="hasOneOrThirteen(Number(index)) === true">
        <div class="playerCardsRaus playerCardsRausTL">13</div>
        <div class="playerCardsRaus playerCardsRausTR">13</div>
        <div class="playerCardsRaus playerCardsRausBL">1</div>
        <div class="playerCardsRaus playerCardsRausBR">1</div>
      </template>
      <transition-group name="list">
        <CardImage
          v-for="c in player.remainingCards"
          :key="`Player-${String(index)}-RemCard-${c}`"
          :card="c === 1 && hasOneOrThirteen(Number(index)) ? 'kannraus' : 'card'"
          draggable="false"
          :class="{
            posAbsolute: c > 1,
            remainingCards: true,
            remainingCardsActiveLeft: c === player.remainingCards && player.active === true && !(player.narrFlag[0] == true && player.narrFlag[1] === false),
            remainingCardsActiveRight:
              positionStyles.stylePositionCards?.[rotateIndex(Number(index))].includes('right') &&
              c === player.remainingCards &&
              player.active === true &&
              !(player.narrFlag[0] == true && player.narrFlag[1] === false),
          }"
          :style="c > 1 ? `${positionStyles.stylePositionCards?.[rotateIndex(Number(index))].includes('right') ? 'right' : 'left'}: ${(c - 1) * 42}%;` : ''"
        />
      </transition-group>
      <Aussetzen
        v-if="player.active && miscState.aussetzenFlag"
        :style="`left: ${50 + 15 * player.remainingCards * (positionStyles.stylePositionCards?.[rotateIndex(Number(index))].includes('right') ? -1 : 1)}%`"
        class="aussetzenSign"
      />
    </div>
    <ProfilePicture
      v-if="player.bot === false"
      :username="String(player.name)"
      :class="`posAbsolute playerPicture ${miscState.players.length === 6 ? `playerPicture6${positionStyles.turned ? 'turned' : ''}` : ''} ${
        (index === miscState.gamePlayer && !miscState.viewerMode && router.currentRoute.value.name === 'Game') || profileClickable(Number(index)) ? 'clickable' : ''
      }`"
      :style="positionStyles.stylePositionPictures?.[rotateIndex(Number(index))]"
      :online="Boolean(miscState.onlineGamePlayers.includes(index))"
      @click="toggle($event, Number(index))"
    />
    <div
      v-if="player.bot === true"
      v-tooltip.top="{ value: botTitel(player.botID), disabled: botTitel(player.botID) == null }"
      :class="`posAbsolute playerPicture ${miscState.players.length === 6 ? `playerPicture6${positionStyles.turned ? 'turned' : ''}` : ''} ${
        index === miscState.gamePlayer && !miscState.viewerMode && router.currentRoute.value.name === 'Game' ? 'clickable' : ''
      }`"
      class="botPicture"
      :style="positionStyles.stylePositionPictures?.[rotateIndex(Number(index))]"
      @click="botZeigen($event, player.botID)"
    >
      🤖
    </div>
  </div>

  <Popover
    ref="botRef"
    style="max-width: 300px"
  >
    <div
      v-if="gezeigterBot != null"
      class="botFenster"
    >
      <strong>{{ botTitel(gezeigterBot) }}</strong>
      <p>{{ botInfo(gezeigterBot, t).beschreibung }}</p>
      <a
        :href="router.resolve({ name: 'Bots' }).href"
        target="_blank"
      >
        {{ t('Bots.alleBots') }}
      </a>
    </div>
  </Popover>

  <Popover
    ref="profileRef"
    style="width: 260px"
  >
    <div
      v-if="shownPlayer != null"
      class="profileWindow"
    >
      <div class="profileHead">
        <ProfilePicture
          :username="shownPlayer"
          class="profileWindowPicture"
        />
        <strong>{{ shownPlayer }}</strong>
      </div>
      <p
        v-if="shownStats?.userDescription"
        class="profileDescription"
      >
        {{ shownStats.userDescription }}
      </p>
      <div
        v-if="shownStats != null"
        class="profileNumbers"
      >
        <span>{{ t('Game.Profile.games', playedGames) }}</span>
        <span v-if="playedGames > 0">{{ t('Game.Profile.winRate', { n: winRate }) }}</span>
      </div>
      <a
        :href="router.resolve({ name: 'Profile', params: { username: shownPlayer } }).href"
        target="_blank"
      >
        {{ t('Game.Profile.openProfile') }}
      </a>
    </div>
  </Popover>

  <Popover
    ref="opRef"
    style="max-width: 300px"
  >
    <EmojiSelector
      :misc-state="miscState"
      @close="opRef?.hide()"
      @bearbeiten="emojisBearbeiten"
    />
  </Popover>

  <!-- Emojis im Spiel bearbeiten: dieselbe Ansicht wie in den Einstellungen, die Partie bleibt offen -->
  <Dialog
    v-model:visible="emojiDialog"
    :header="t('Settings.InGameEmojis.header')"
    modal
    dismissable-mask
    style="width: min(28rem, 95vw)"
  >
    <SettingsInGameEmojis />
  </Dialog>
</template>

<script setup lang="ts">
import ProfilePicture from '@/components/ProfilePicture.vue'
import Aussetzen from '@/components/icons/AussetzenSymbol.vue'
import CardImage from '@/components/assets/CardImage.vue'
import Popover from 'primevue/popover'
import Dialog from 'primevue/dialog'
import SettingsInGameEmojis from '@/components/SettingsView/SettingsInGameEmojis.vue'
import EmojiSelector from './EmojiSelector.vue'

import type { PositionStylesState } from '@/services/compositionGame/usePositionStyles'
import type { MiscStateType } from '@/services/compositionGame/useMisc'
import { computed, ref } from 'vue'
import { type PlayerFrontendStatistic, DefaultService as Service } from '@/generatedClient/index.ts'
import { useI18n } from 'vue-i18n'
import router from '@/router'
import { botInfo } from '@/views/kiStufen'

const { t } = useI18n()
const opRef = ref<undefined | InstanceType<typeof Popover>>()
// Stift in der Emoji-Leiste: Leiste schließen, Bearbeiten-Fenster öffnen
const emojiDialog = ref(false)
function emojisBearbeiten() {
  opRef.value?.hide()
  emojiDialog.value = true
}
const botRef = ref<undefined | InstanceType<typeof Popover>>()
const gezeigterBot = ref<number | null>(null)

const props = defineProps<{
  positionStyles: PositionStylesState
  miscState: MiscStateType
}>()

function hasOneOrThirteen(index: number): boolean {
  return 'tradeInformation' in props.miscState.players[index] && props.miscState.players[index].tradeInformation?.[0] === true
}

function rotateIndex(index: number) {
  return (index + props.miscState.players.length - props.positionStyles.nRotate) % props.miscState.players.length
}

// Welcher Bot an einem Sitz spielt (#252). Nur in Online-Partien: in der KI-Partie im Browser
// und in der Vorschau auf der Startseite stehen an den Sitzen nur Platzhalter.
function botTitel(botID: number | null): string | undefined {
  if (botID == null || router.currentRoute.value.name !== 'Game') return undefined
  const b = botInfo(botID, t)
  return b.schwierigkeit == null ? b.name : `${b.name} (${b.schwierigkeit})`
}

function botZeigen(event: Event, botID: number | null) {
  if (botTitel(botID) == null) return
  gezeigterBot.value = botID
  botRef.value?.toggle(event)
}

function toggle(event: Event, index: number) {
  if (index === props.miscState.gamePlayer && !props.miscState.viewerMode && router.currentRoute.value.name === 'Game') {
    opRef.value?.toggle(event)
  } else {
    showProfile(event, index)
  }
}

// Profile of the other players during the game (#281), without leaving the game.
// Only in online games: in the browser AI game and the preview the seats are placeholders.
const profileRef = ref<undefined | InstanceType<typeof Popover>>()
const shownPlayer = ref<string | null>(null)
const shownStats = ref<PlayerFrontendStatistic | null>(null)

function profileClickable(index: number): boolean {
  const player = props.miscState.players[index]
  const own = index === props.miscState.gamePlayer && !props.miscState.viewerMode
  return router.currentRoute.value.name === 'Game' && player != null && player.bot === false && !own && player.name !== ''
}

async function showProfile(event: Event, index: number) {
  if (!profileClickable(index)) return
  const name = String(props.miscState.players[index].name)
  const sameOpen = shownPlayer.value === name
  profileRef.value?.toggle(event)
  if (sameOpen) return
  shownPlayer.value = name
  shownStats.value = null
  try {
    const stats = await Service.getPlayerStats(name)
    if (shownPlayer.value === name) shownStats.value = stats
  } catch (err) {
    console.log(err)
  }
}

const playedGames = computed(() => {
  const g = shownStats.value?.gamesDistribution
  return g == null ? 0 : g.won4 + g.lost4 + g.won6 + g.lost6
})
const winRate = computed(() => {
  const g = shownStats.value?.gamesDistribution
  return g == null || playedGames.value === 0 ? 0 : Math.round((100 * (g.won4 + g.won6)) / playedGames.value)
})
</script>

<style scoped>
.clickable {
  cursor: pointer;
}

.profileWindow {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.profileHead {
  display: flex;
  align-items: center;
  gap: 10px;
}

.profileWindowPicture {
  width: 48px;
  height: 48px;
  border-radius: 20%;
}

.profileDescription {
  margin: 0;
  font-size: 0.9em;
  white-space: pre-wrap;
}

.profileNumbers {
  display: flex;
  gap: 12px;
  font-size: 0.9em;
}

.posAbsolute {
  position: absolute;
}

.playerName {
  margin: 0;
  font-size: calc(3.5 / 100 * var(--board-size-in-px));
  height: 4%;
  z-index: 10;
}

.playerCards {
  height: 6%;
  width: 3.6%;
  z-index: 10;
}

.aussetzenSign {
  width: calc(var(--board-size-in-px) * 0.08);
  height: calc(var(--board-size-in-px) * 0.08);
  transform: translate(-50%, -50%);
  top: 50%;
  position: absolute;
  opacity: 0.7;
  z-index: 20;
}

.playerPicture {
  box-sizing: border-box;
  display: block;
  width: 6%;
  height: 6%;
  margin: 0;
  padding: 0;
  z-index: 10;
  border-radius: 20%;
}

.playerPicture6 {
  width: 6.93%;
}

.playerPicture6turned {
  width: 5.19%;
}

.remainingCards {
  top: 0;
  height: 100%;
  object-fit: contain;
  border-radius: 9%/5.42%;
}

.remainingCardsActiveLeft {
  transform-origin: 100% 100%;
  transform: translate(-15%, 0) rotate(20deg);
}

.remainingCardsActiveRight {
  transform-origin: 0% 100%;
  transform: translate(13%, 0) rotate(-20deg);
}

.playerCardsRaus {
  color: var(--tac-red);
  position: absolute;
  font-size: calc(0.015 * var(--board-size-in-px));
  font-family: 'tacfontregular', Monospace;
}

.playerCardsRausTL {
  top: 2%;
  left: 2%;
}

.playerCardsRausTR {
  top: 2%;
  right: 2%;
}

.playerCardsRausBL {
  bottom: 2%;
  left: 12%;
  transform: rotate(180deg);
}

.playerCardsRausBR {
  bottom: 2%;
  right: 12%;
  transform: rotate(180deg);
}

.list-enter-active,
.list-leave-active {
  transition: all 0.6s;
}

.list-enter-from,
.list-leave-to {
  opacity: 0;
  transform: none;
}

.botFenster p {
  margin: 6px 0;
}

.botPicture {
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 5vmin;
}
</style>
