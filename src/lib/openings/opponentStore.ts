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
  let pgn: string
  try {
    pgn = await fetchLichessGamesPgn(url, proxyUrl)
  } catch (e) {
    // The import error text for 404 is about the User-Agent. Here 404 means an unknown user.
    if (e instanceof Error && e.message.startsWith('HTTP 404')) {
      throw new Error(`Lichess has no user with the name "${name}".`)
    }
    throw e
  }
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
