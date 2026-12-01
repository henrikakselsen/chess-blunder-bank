import { db } from '../../db'
import { fetchLichessGamesPgn } from '../fetchPgn'
import { normalizeLichessUsername } from '../lichessUrl'
import { buildOpponentGamesUrl, parseOpponentGames, type PerfType } from './opponentGames'

/** Fetches the opponent's last games and replaces the games that were stored for this opponent. */
export async function importOpponent(displayName: string, perfTypes: PerfType[]): Promise<number> {
  const name = displayName.trim()
  const username = normalizeLichessUsername(name)
  const url = buildOpponentGamesUrl(name, perfTypes)
  const proxyUrl = buildOpponentGamesUrl(name, perfTypes, '/lichess')
  const pgn = await fetchLichessGamesPgn(url, proxyUrl)
  const games = parseOpponentGames(pgn, name)
  await db.transaction('rw', db.opponents, db.opponentGames, async () => {
    await db.opponentGames.where('opponent').equals(username).delete()
    await db.opponentGames.bulkAdd(games.map((g) => ({ ...g, opponent: username })))
    await db.opponents.put({
      username,
      displayName: name,
      perfTypes,
      gameCount: games.length,
      fetchedAt: Date.now(),
    })
  })
  return games.length
}

export async function deleteOpponent(username: string): Promise<void> {
  await db.transaction('rw', db.opponents, db.opponentGames, async () => {
    await db.opponentGames.where('opponent').equals(username).delete()
    await db.opponents.delete(username)
  })
}
