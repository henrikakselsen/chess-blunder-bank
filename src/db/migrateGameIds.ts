import type { Transaction } from 'dexie'
import { captureException } from '../lib/errorLog'
import { extractLichessGameId, lichessGameIdFromPgnText } from '../lib/lichessUrl'
import type {
  ImportedGameRow,
  InstructiveMarkRow,
  MissedMateRow,
  MistakeRow,
  MistakeTagRow,
  OpeningGameRow,
} from './schema'

/**
 * Finds the stored games that have an offline id but a Lichess id.
 * Before the parser accepted https://lichess.org/game/<id>, every Lichess import got an offline id.
 * The id comes from the PGN. If the game has no PGN, it comes from the game URL of its
 * blunders or missed mates, which kept the raw Site tag.
 */
export function planGameIdMigration(
  games: Pick<ImportedGameRow, 'gameId' | 'pgn'>[],
  findings: { gameId: string; gameUrl: string }[] = [],
): Map<string, string> {
  const urls = new Map<string, string>()
  for (const f of findings) {
    if (f.gameId.startsWith('offline-') && f.gameUrl && !urls.has(f.gameId)) urls.set(f.gameId, f.gameUrl)
  }
  const plan = new Map<string, string>()
  for (const game of games) {
    if (!game.gameId.startsWith('offline-')) continue
    const id =
      (game.pgn ? lichessGameIdFromPgnText(game.pgn) : null) ?? extractLichessGameId(urls.get(game.gameId))
    if (id) plan.set(game.gameId, id)
  }
  return plan
}

/**
 * Changes offline ids to Lichess ids in all tables. If the same game is also stored with its
 * Lichess id, the rows with the Lichess id stay. Notes, review state, tags and stars from the
 * offline rows move to them.
 */
export async function migrateOfflineGameIds(tx: Transaction): Promise<void> {
  const games = tx.table<ImportedGameRow, string>('importedGames')
  const mistakes = tx.table<MistakeRow, number>('mistakes')
  const mistakeTags = tx.table<MistakeTagRow, number>('mistakeTags')
  const mates = tx.table<MissedMateRow, number>('missedMates')
  const marks = tx.table<InstructiveMarkRow, number>('instructiveMarks')
  const openings = tx.table<OpeningGameRow, string>('openingGames')

  const findings = [...(await mistakes.toArray()), ...(await mates.toArray())]
  const plan = planGameIdMigration(await games.toArray(), findings)

  for (const [oldId, newId] of plan) {
    try {
      await migrateOneGame(oldId, newId)
    } catch (e) {
      // One bad game must not stop the upgrade. The rows that did not change keep the offline id.
      captureException('db.migrateGameIds', e, { gameId: oldId })
    }
  }

  async function migrateOneGame(oldId: string, newId: string) {
    const gameUrl = `https://lichess.org/${newId}`
    const oldGame = await games.get(oldId)
    const existing = await games.get(newId)
    if (existing) {
      if (!existing.pgn && oldGame?.pgn) await games.update(newId, { pgn: oldGame.pgn })
    } else if (oldGame) {
      await games.add({ ...oldGame, gameId: newId })
    }
    await games.delete(oldId)

    for (const m of await mistakes.where('gameId').equals(oldId).toArray()) {
      const twin = existing
        ? await mistakes.where('gameId').equals(newId).filter((r) => r.ply === m.ply).first()
        : undefined
      if (!twin) {
        await mistakes.update(m.id!, { gameId: newId, gameUrl })
        continue
      }
      await mistakes.update(twin.id!, {
        comment: twin.comment || m.comment,
        reviewed: twin.reviewed || m.reviewed,
        reviewedAt: twin.reviewedAt ?? m.reviewedAt,
      })
      for (const link of await mistakeTags.where('mistakeId').equals(m.id!).toArray()) {
        const has = await mistakeTags.where('[mistakeId+tagId]').equals([twin.id!, link.tagId]).first()
        if (!has) await mistakeTags.add({ mistakeId: twin.id!, tagId: link.tagId })
      }
      await mistakeTags.where('mistakeId').equals(m.id!).delete()
      await mistakes.delete(m.id!)
    }

    for (const m of await mates.where('gameId').equals(oldId).toArray()) {
      const twin = existing
        ? await mates.where('gameId').equals(newId).filter((r) => r.ply === m.ply).first()
        : undefined
      if (!twin) {
        await mates.update(m.id!, { gameId: newId, gameUrl })
        continue
      }
      await mates.update(twin.id!, {
        reviewed: twin.reviewed || m.reviewed,
        reviewedAt: twin.reviewedAt ?? m.reviewedAt,
      })
      await mates.delete(m.id!)
    }

    for (const mark of await marks.where('kind').anyOf('mistake', 'mate').filter((r) => r.gameId === oldId).toArray()) {
      const has = await marks.where('[kind+gameId+ply]').equals([mark.kind, newId, mark.ply]).first()
      if (has) await marks.delete(mark.id!)
      else await marks.update(mark.id!, { gameId: newId })
    }

    const opening = await openings.get(oldId)
    if (opening) {
      if (!(await openings.get(newId))) await openings.add({ ...opening, gameId: newId, lichessId: newId })
      await openings.delete(oldId)
    }
  }
}
