import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Game } from '../../game/game'
import { getCards } from '../../game/serverOutput'
import type { MoveTextOrBall } from '../../types/ball'
import { projectMoveToGamePlayer } from '../normalize/normalize'
import { getAiData } from '../simulation/output'
import { kartenlage } from './Netz'
import { spielNachTausch } from './simulator'
import { stufenBot } from './stufen'

// Fester Zufall: bei jedem Lauf dieselben Partien
beforeEach(() => {
  let saat = 1
  vi.spyOn(Math, 'random').mockImplementation(() => (saat = (saat * 16807) % 2147483647) / 2147483647)
})
afterEach(() => {
  vi.restoreAllMocks()
})

function bot(stufe: string) {
  const b = stufenBot(stufe)
  if (b == null) throw new Error('Unbekannte Stufe ' + stufe)
  return b
}

/** Laesst schnelle Bots ohne Netz spielen; `vorZug` sieht jede Stellung, in der einer waehlen muss. */
function spiele(spieler: number, stufe: string, zuege: number, vorZug: (g: Game, sitz: number) => void) {
  const bots = Array.from({ length: spieler }, () => bot(stufe))
  const g = new Game(spieler, 2, true, false)
  for (let i = 0; i < zuege && !g.gameEnded; i++) {
    if (g.cards.players.every((h) => h.length === 0)) g.performAction('dealCards', 0)
    g.updateCardsWithMoves()
    const hat = (s: number) => g.cards.players[s].length > 0
    const narr = g.narrFlag.some(Boolean)
    let sitz = g.activePlayer
    if (g.tradeFlag) sitz = g.tradedCards.findIndex((c, s) => c == null && hat(s))
    else if (narr) sitz = g.narrFlag.findIndex((f, s) => !f && hat(s))
    const beenden = !g.tradeFlag && !narr && getCards(g, sitz).every((c) => c.textAction === 'beenden')
    let zug: MoveTextOrBall
    if (narr && !g.tradeFlag) zug = [sitz, 0, 'narr']
    else if (beenden) zug = [sitz, 0, 'beenden']
    else {
      vorZug(g, sitz)
      zug = projectMoveToGamePlayer(g, bots[sitz].choose(getAiData(g, sitz)), sitz)
    }
    if (!g.checkMove(zug)) throw new Error('Ungueltiger Zug ' + JSON.stringify(zug))
    g.performAction(zug, 0)
  }
}

describe.each([
  { spieler: 4, stufe: 'heuristik' },
  { spieler: 6, stufe: 'gruenschnabel' },
])('Wer die Hand beginnt, $spieler Spieler', ({ spieler, stufe }) => {
  test('dealingPlayer hat den ersten Zug, die Handgroessen stimmen beim Tausch und im ersten Umlauf', () => {
    let tausche = 0
    let haende = 0
    let zuege = 0
    spiele(spieler, stufe, 200, (g, sitz) => {
      const d = getAiData(g, sitz)
      const gelegt = g.cards.discardPile
      if (g.tradeFlag) {
        tausche++
        expect(kartenlage(d).handGroessen).toEqual(Array(spieler).fill(g.cards.players[sitz].length))
        return
      }
      // Teufel, Narr, 8 und TAC bringen die Reihenfolge durcheinander, eine halbe 7 ist kein neuer Zug
      if (gelegt.length >= spieler || g.teufelFlag || gelegt.some((k) => ['teufel', 'narr', '8', 'tac'].includes(k))) return
      if (g.cards.players.some((h) => h.some((k) => k.includes('-')))) return
      if (gelegt.length === 0) {
        haende++
        expect(d.dealingPlayer).toBe(0)
      }
      zuege++
      expect(kartenlage(d).handGroessen).toEqual(Array.from({ length: spieler }, (_, x) => g.cards.players[(sitz + x) % spieler].length))
    })
    expect(tausche).toBeGreaterThan(20)
    expect(haende).toBeGreaterThan(3)
    expect(zuege).toBeGreaterThan(10)
  })

  test('nach dem gedachten Tausch zieht derselbe Spieler wie in der Partie', () => {
    let tausche = 0
    spiele(spieler, stufe, 60, (g, sitz) => {
      if (!g.tradeFlag) return
      tausche++
      const gedacht = spielNachTausch(getAiData(g, sitz), 0)
      expect(((gedacht?.activePlayer ?? -1) + sitz) % spieler).toBe(g.cards.dealingPlayer)
    })
    expect(tausche).toBeGreaterThan(5)
  })
})

test('auch die Tauschsuche im 3 gegen 3 laesst dealingPlayer beginnen', () => {
  const g = new Game(6, 2, true, false)
  g.updateCardsWithMoves()
  const d = getAiData(g, 0)
  // Je gedachter Partie: wer zuletzt am Zug war, solange noch alle Karten auf der Hand sind
  const beginner = new Map<Game, number>()
  const echt = Game.prototype.updateCardsWithMoves
  vi.spyOn(Game.prototype, 'updateCardsWithMoves').mockImplementation(function (this: Game) {
    if (this.cards.players.every((h) => h.length === d.cardsWithMoves.length)) beginner.set(this, this.activePlayer)
    echt.call(this)
  })
  bot('faehrtenleger').choose(d)
  expect(beginner.size).toBeGreaterThan(10)
  expect(new Set(beginner.values())).toEqual(new Set([d.dealingPlayer]))
})
