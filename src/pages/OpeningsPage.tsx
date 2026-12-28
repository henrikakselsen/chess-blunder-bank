import { useLiveQuery } from 'dexie-react-hooks'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { db } from '../db'
import { loadImportPreferences } from '../lib/importPreferences'
import {
  analyseOpenings,
  type AnalyseOpeningsProgress,
  type AnalyseOpeningsResult,
} from '../lib/openings/analyseOpenings'
import { groupByOpening, UNKNOWN_OPENING } from '../lib/openings/openingMistakes'

type ColorFilter = 'all' | 'white' | 'black'

function moveLabel(ply: number, san: string): string {
  const n = Math.ceil(ply / 2)
  return ply % 2 === 1 ? `${n}. ${san}` : `${n}… ${san}`
}

function gameLink(lichessId: string | undefined, color: 'white' | 'black', ply: number): string | null {
  if (!lichessId) return null
  return `https://lichess.org/${lichessId}${color === 'black' ? '/black' : ''}#${ply}`
}

function summary(r: AnalyseOpeningsResult): string {
  const lines = [
    `Games analysed: ${r.gamesAnalysed} (skipped ${r.gamesSkipped}, failed ${r.gamesFailed}).`,
    `Opening mistakes found: ${r.mistakesFound}. New positions in the blunder bank: ${r.mistakesAdded}.`,
    `Evals that the PGN did not have: ${r.evals.cache} from the cache, ${r.evals.cloud} from Lichess cloud eval, ${r.evals.stockfish} from Stockfish.`,
  ]
  if (r.missingEvals > 0) lines.push(`Moves with no eval: ${r.missingEvals}. These moves are not in the count.`)
  return lines.join('\n')
}

export function OpeningsPage() {
  const prefs = useMemo(() => loadImportPreferences(), [])
  const [thresholdText, setThresholdText] = useState(String(prefs.evalThresholdPawns))
  const parsedThreshold = Number.parseFloat(thresholdText.replace(',', '.'))
  const thresholdValid = Number.isFinite(parsedThreshold) && parsedThreshold > 0
  const threshold = thresholdValid ? parsedThreshold : prefs.evalThresholdPawns
  const [color, setColor] = useState<ColorFilter>('white')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<AnalyseOpeningsProgress | null>(null)
  const [waitMessage, setWaitMessage] = useState<string | null>(null)
  const [log, setLog] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => () => abortRef.current?.abort(), [])

  const rows = useLiveQuery(() => db.openingGames.toArray(), [])
  // Games with no stored PGN cannot be analysed, so they do not count as new.
  const importedCount = useLiveQuery(() => db.importedGames.filter((g) => Boolean(g.pgn)).count(), [])

  const groups = useMemo(() => {
    const filtered = (rows ?? []).filter((r) => !r.skipped && (color === 'all' || r.myColor === color))
    return groupByOpening(filtered)
  }, [rows, color])

  const pending = Math.max(
    0,
    (importedCount ?? 0) - (rows?.filter((r) => r.thresholdPawns === threshold).length ?? 0),
  )

  async function run(all: boolean) {
    const username = prefs.lichessUsername.trim()
    if (!username) {
      setLog('Enter your Lichess username on the Import page first.')
      return
    }
    const controller = new AbortController()
    abortRef.current = controller
    setBusy(true)
    setLog(null)
    try {
      const result = await analyseOpenings({
        username,
        thresholdPawns: threshold,
        all,
        signal: controller.signal,
        onProgress: setProgress,
        onWait: setWaitMessage,
      })
      if (!controller.signal.aborted) setLog(summary(result))
    } catch (e) {
      if (!controller.signal.aborted) {
        setLog(`The analysis stopped.\n${e instanceof Error ? e.message : String(e)}`)
      }
    } finally {
      if (abortRef.current === controller) {
        setBusy(false)
        setProgress(null)
        setWaitMessage(null)
      }
    }
  }

  function stop() {
    abortRef.current?.abort()
    setBusy(false)
    setProgress(null)
    setWaitMessage(null)
    setLog('The analysis stopped. The games that are done are saved.')
  }

  const hasUnknown = groups.some((g) => g.openingName === UNKNOWN_OPENING)

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <h1 className="font-display text-[22px] leading-none font-bold">Openings</h1>
        <div className="join">
          {(['white', 'black', 'all'] as const).map((c) => (
            <button
              key={c}
              type="button"
              className={`btn btn-sm join-item ${color === c ? 'btn-primary' : 'btn-outline'}`}
              onClick={() => setColor(c)}
            >
              {c === 'all' ? 'Both colours' : c === 'white' ? 'As White' : 'As Black'}
            </button>
          ))}
        </div>
      </div>

      <p className="max-w-2xl text-sm text-base-content/70">
        The analysis looks at your first 12 moves in each imported game. A move is a mistake when the eval
        drops by the threshold or more. If the PGN has no eval, the app uses Lichess cloud eval, and then
        Stockfish. Each mistake goes into the blunder bank with the tag “opening”.
      </p>

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span>Threshold (pawns)</span>
          <input
            type="number"
            className={`input input-sm w-24 ${thresholdValid ? '' : 'input-error'}`}
            min={0.5}
            step={0.5}
            value={thresholdText}
            disabled={busy}
            onChange={(e) => setThresholdText(e.target.value)}
          />
        </label>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !thresholdValid} onClick={() => void run(false)}>
          Analyse new games{pending > 0 ? ` (${pending})` : ''}
        </button>
        <button type="button" className="btn btn-outline btn-sm" disabled={busy || !thresholdValid} onClick={() => void run(true)}>
          Analyse all games again
        </button>
        {busy ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={stop}>
            Stop
          </button>
        ) : null}
      </div>

      {busy && progress ? (
        <div className="space-y-1">
          <progress className="progress progress-primary w-full max-w-md" value={progress.current} max={Math.max(1, progress.total)} />
          <p className="font-mono text-xs text-base-content/60">
            Game {Math.min(progress.current + 1, progress.total)} of {progress.total}
            {waitMessage ? ` — ${waitMessage}` : ''}
          </p>
        </div>
      ) : null}

      {log ? (
        <pre className="border border-l-[3px] border-base-300 border-l-primary bg-base-100 p-4 font-mono text-[13px] whitespace-pre-wrap">
          {log}
        </pre>
      ) : null}

      {hasUnknown ? (
        <p className="text-sm text-warning">
          Some games have no opening name. To get the names, import the games again on the Import page with
          “Update duplicates”, then analyse again.
        </p>
      ) : null}

      {groups.length === 0 ? (
        <p className="text-sm text-base-content/60">No analysed games yet. Select “Analyse new games”.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="table table-sm">
            <thead>
              <tr>
                <th>Opening</th>
                <th>ECO</th>
                {color === 'all' ? <th>Colour</th> : null}
                <th className="text-right">Games</th>
                <th className="text-right">Games with mistakes</th>
                <th className="text-right">Mistakes</th>
                <th className="text-right">Average loss</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => {
                const isOpen = open === g.key
                const mistakes = g.rows
                  .flatMap((r) => r.mistakes.map((m) => ({ ...m, gameId: r.gameId, lichessId: r.lichessId, color: r.myColor })))
                  .sort((a, b) => b.lossPawns - a.lossPawns)
                return (
                  <Fragment key={g.key}>
                    <tr
                      className={`cursor-pointer hover:bg-base-100 ${isOpen ? 'bg-base-100' : ''}`}
                      onClick={() => setOpen(isOpen ? null : g.key)}
                    >
                      <td>
                        <span className="mr-1.5 inline-block w-3 text-base-content/50">{isOpen ? '▾' : '▸'}</span>
                        {g.openingName}
                      </td>
                      <td className="font-mono">{g.eco}</td>
                      {color === 'all' ? <td>{g.myColor === 'white' ? 'White' : 'Black'}</td> : null}
                      <td className="text-right font-mono">{g.games}</td>
                      <td className="text-right font-mono">
                        {g.gamesWithMistake} ({Math.round((g.gamesWithMistake / g.games) * 100)}%)
                      </td>
                      <td className="text-right font-mono">{g.mistakes}</td>
                      <td className="text-right font-mono">{g.mistakes ? `−${g.avgLossPawns.toFixed(2)}` : '—'}</td>
                    </tr>
                    {isOpen ? (
                      <tr>
                        <td colSpan={color === 'all' ? 7 : 6} className="bg-base-100">
                          {mistakes.length === 0 ? (
                            <p className="text-sm text-base-content/60">No mistakes in this opening.</p>
                          ) : (
                            <ul className="flex flex-col gap-1">
                              {mistakes.map((m) => {
                                const href = gameLink(m.lichessId, m.color, m.ply)
                                return (
                                  <li key={`${m.gameId}-${m.ply}`} className="flex flex-wrap gap-x-3 font-mono text-[13px]">
                                    <span className="w-24">{moveLabel(m.ply, m.san)}</span>
                                    <span className="w-16 text-error">−{m.lossPawns.toFixed(2)}</span>
                                    {href ? (
                                      <a className="link link-primary" href={href} target="_blank" rel="noreferrer">
                                        Open game on Lichess
                                      </a>
                                    ) : (
                                      <span className="text-base-content/50">{m.gameId}</span>
                                    )}
                                  </li>
                                )
                              })}
                            </ul>
                          )}
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
