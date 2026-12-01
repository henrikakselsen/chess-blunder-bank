import { Chess } from 'chess.js'
import { useLiveQuery } from 'dexie-react-hooks'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Chessboard } from 'react-chessboard'
import type { Arrow, PieceDropHandlerArgs } from 'react-chessboard'
import { boardSize, boardThemeOptions } from '../components/boardTheme'
import { SideToMoveBadge } from '../components/SideToMoveBadge'
import { StatusLine, type StatusTone } from '../components/StatusLine'
import { VerdictCard } from '../components/VerdictCard'
import { db } from '../db'
import type { OpponentGameRow } from '../db/schema'
import { analyzeReviewMove } from '../lib/engine/reviewMoveAnalysis'
import type { ReviewMoveVerdict } from '../lib/engine/types'
import { useStockfish } from '../lib/engine/useStockfish'
import { sanToSquares } from '../lib/engine/verdictDisplay'
import { captureException } from '../lib/errorLog'
import { loadImportPreferences } from '../lib/importPreferences'
import { OPPONENT_MAX_GAMES, PERF_TYPES, type PerfType } from '../lib/openings/opponentGames'
import { deleteOpponent, importOpponent } from '../lib/openings/opponentStore'
import {
  buildPositionTree,
  movesAt,
  OPENING_PLIES,
  pickWeighted,
  scorePercent,
  type PositionTree,
} from '../lib/openings/positionTree'
import { sideToMoveFromFen } from '../lib/sideToMove'

type Color = 'white' | 'black'
type Tab = 'explorer' | 'drill'

const ARROW_COLOR = '#5fa8c5'

function fenAfter(sans: string[]): string {
  const chess = new Chess()
  for (const san of sans) chess.move(san)
  return chess.fen()
}

function lineText(sans: string[]): string {
  return sans
    .map((san, i) => (i % 2 === 0 ? `${i / 2 + 1}. ${san}` : san))
    .join(' ')
}

function Board({
  fen,
  orientation,
  arrows = [],
  onPieceDrop,
  allowDragging = false,
}: {
  fen: string
  orientation: Color
  arrows?: Arrow[]
  onPieceDrop?: (args: PieceDropHandlerArgs) => boolean
  allowDragging?: boolean
}) {
  return (
    <div style={{ width: boardSize(), maxWidth: '100%' }}>
      <Chessboard
        options={{
          ...boardThemeOptions,
          position: fen,
          boardOrientation: orientation,
          allowDragging,
          canDragPiece: ({ piece }) => piece.pieceType.startsWith(new Chess(fen).turn()),
          onPieceDrop,
          arrows,
        }}
      />
    </div>
  )
}

function Explorer({ tree, opponentColor, opponentName }: { tree: PositionTree; opponentColor: Color; opponentName: string }) {
  const [line, setLine] = useState<string[]>([])
  const fen = useMemo(() => fenAfter(line), [line])
  const moves = useMemo(() => movesAt(tree, fen), [tree, fen])
  const total = moves.reduce((s, m) => s + m.count, 0)
  const opponentToMove = sideToMoveFromFen(fen) === opponentColor
  const arrows = useMemo(() => {
    const top = moves[0] ? sanToSquares(fen, moves[0].san) : null
    return top ? [{ startSquare: top.from, endSquare: top.to, color: ARROW_COLOR }] : []
  }, [moves, fen])

  return (
    <div className="flex flex-col gap-5 xl:flex-row">
      <Board fen={fen} orientation={opponentColor === 'white' ? 'black' : 'white'} arrows={arrows} />
      <div className="min-w-0 flex-1 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-outline btn-xs" disabled={line.length === 0} onClick={() => setLine([])}>
            Start
          </button>
          <button
            type="button"
            className="btn btn-outline btn-xs"
            disabled={line.length === 0}
            onClick={() => setLine((l) => l.slice(0, -1))}
          >
            Back
          </button>
          <span className="font-mono text-[13px]">{line.length ? lineText(line) : 'Start position'}</span>
        </div>
        <p className="text-sm text-base-content/70">
          {opponentToMove
            ? `${opponentName} is to move. These are the moves from ${opponentName}'s games.`
            : `You are to move. These are the moves that ${opponentName}'s opponents played.`}{' '}
          The score is for {opponentName}.
        </p>
        {moves.length === 0 ? (
          <p className="text-sm text-base-content/60">No games from this position.</p>
        ) : (
          <table className="table table-sm">
            <thead>
              <tr>
                <th>Move</th>
                <th className="text-right">Games</th>
                <th className="text-right">Share</th>
                <th className="text-right">{opponentName} score</th>
                <th className="text-right">W / D / L</th>
              </tr>
            </thead>
            <tbody>
              {moves.map((m) => (
                <tr key={m.san} className="cursor-pointer hover:bg-base-100" onClick={() => setLine((l) => [...l, m.san])}>
                  <td className="font-mono font-bold">{m.san}</td>
                  <td className="text-right font-mono">{m.count}</td>
                  <td className="text-right font-mono">{Math.round((m.count / total) * 100)}%</td>
                  <td className="text-right font-mono">{Math.round(scorePercent(m))}%</td>
                  <td className="text-right font-mono text-base-content/60">
                    {m.wins} / {m.draws} / {m.losses}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {line.length >= OPENING_PLIES ? (
          <p className="text-sm text-base-content/60">The tree stops after move 12.</p>
        ) : null}
      </div>
    </div>
  )
}

type DrillPhase = 'opponent' | 'you' | 'checking' | 'wrong' | 'done'

function Drill({
  tree,
  opponentColor,
  opponentName,
  thresholdPawns,
}: {
  tree: PositionTree
  opponentColor: Color
  opponentName: string
  thresholdPawns: number
}) {
  const engineState = useStockfish()
  const youColor: Color = opponentColor === 'white' ? 'black' : 'white'
  const [line, setLine] = useState<string[]>([])
  const [phase, setPhase] = useState<DrillPhase>(opponentColor === 'white' ? 'opponent' : 'you')
  const [status, setStatus] = useState<{ text: string; tone: StatusTone } | null>(null)
  const [verdict, setVerdict] = useState<ReviewMoveVerdict | null>(null)
  const [tryFen, setTryFen] = useState<string | null>(null)
  const [bestShown, setBestShown] = useState(false)
  const genRef = useRef(0)
  const fen = useMemo(() => fenAfter(line), [line])

  const restart = useCallback(() => {
    genRef.current += 1
    setLine([])
    setVerdict(null)
    setTryFen(null)
    setBestShown(false)
    setStatus(null)
    setPhase(opponentColor === 'white' ? 'opponent' : 'you')
  }, [opponentColor])

  // The opponent plays a move from the games, in proportion to how often it occurs.
  useEffect(() => {
    if (phase !== 'opponent') return
    const gen = genRef.current
    const t = setTimeout(() => {
      if (gen !== genRef.current) return
      if (line.length >= OPENING_PLIES) {
        setPhase('done')
        setStatus({ text: 'Line complete: you got to move 12.', tone: 'success' })
        return
      }
      const choice = pickWeighted(movesAt(tree, fen))
      if (!choice) {
        setPhase('done')
        setStatus({
          text: `${opponentName} has no games from this position. The line ends here.`,
          tone: line.length > 0 ? 'success' : 'neutral',
        })
        return
      }
      setLine((l) => [...l, choice.san])
      setPhase(line.length + 1 >= OPENING_PLIES ? 'done' : 'you')
      if (line.length + 1 >= OPENING_PLIES) {
        setStatus({ text: 'Line complete: you got to move 12.', tone: 'success' })
      }
    }, 450)
    return () => clearTimeout(t)
  }, [phase, line.length, tree, fen, opponentName])

  const onPieceDrop = useCallback(
    ({ sourceSquare, targetSquare }: PieceDropHandlerArgs): boolean => {
      if (!targetSquare || phase !== 'you') return false
      if (engineState !== 'ready') {
        setStatus({ text: 'Stockfish is still loading. Wait a moment.', tone: 'neutral' })
        return false
      }
      const chess = new Chess(fen)
      let move
      try {
        move = chess.move({ from: sourceSquare, to: targetSquare, promotion: 'q' })
      } catch {
        setStatus({ text: 'Illegal move. Try again.', tone: 'error' })
        return false
      }
      const gen = ++genRef.current
      setTryFen(chess.fen())
      setPhase('checking')
      setStatus({ text: 'Analysing with Stockfish…', tone: 'neutral' })
      void analyzeReviewMove({
        fenBefore: fen,
        from: sourceSquare,
        to: targetSquare,
        blunderSan: '',
        blunderThresholdPawns: thresholdPawns,
      })
        .then((v) => {
          if (gen !== genRef.current) return
          if (v.quality === 'best' || v.quality === 'good') {
            setTryFen(null)
            setLine((l) => [...l, move.san])
            setStatus({ text: `${move.san}: ${v.quality === 'best' ? 'best move' : 'good move'}.`, tone: 'success' })
            setPhase('opponent')
          } else {
            setVerdict(v)
            setBestShown(false)
            setStatus(null)
            setPhase('wrong')
          }
        })
        .catch((e) => {
          if (gen !== genRef.current) return
          captureException('prep.drill', e)
          setTryFen(null)
          setStatus({ text: 'The analysis failed. Try the move again.', tone: 'error' })
          setPhase('you')
        })
      return false
    },
    [phase, engineState, fen, thresholdPawns],
  )

  const tryAgain = () => {
    genRef.current += 1
    setVerdict(null)
    setTryFen(null)
    setBestShown(false)
    setPhase('you')
  }

  const best = bestShown && verdict ? sanToSquares(fen, verdict.bestMoveSan) : null
  const arrows: Arrow[] = best ? [{ startSquare: best.from, endSquare: best.to, color: '#5fc58c' }] : []

  return (
    <div className="flex flex-col gap-5 xl:flex-row">
      <Board
        fen={tryFen ?? fen}
        orientation={youColor}
        arrows={arrows}
        onPieceDrop={onPieceDrop}
        allowDragging={phase === 'you'}
      />
      <div className="min-w-0 flex-1 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <SideToMoveBadge side={sideToMoveFromFen(tryFen ?? fen)} />
          <button type="button" className="btn btn-outline btn-xs" onClick={restart}>
            New line
          </button>
        </div>
        <p className="font-mono text-[13px]">{line.length ? lineText(line) : 'Start position'}</p>
        <p className="text-sm text-base-content/70">
          {opponentName} plays the moves from the games, in proportion to how often they occur. Play a move that
          Stockfish calls best or good.
        </p>
        {status ? <StatusLine tone={status.tone}>{status.text}</StatusLine> : null}
        {phase === 'wrong' && verdict ? (
          <VerdictCard
            verdict={verdict}
            bestShown={bestShown}
            threatsShown={false}
            hasThreats={false}
            actions={
              <>
                <button type="button" className="btn btn-primary btn-sm" onClick={tryAgain}>
                  Try again
                </button>
                {verdict.bestMoveSan ? (
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    aria-pressed={bestShown}
                    onClick={() => setBestShown((s) => !s)}
                  >
                    {bestShown ? 'Hide best move' : 'Show best move'}
                  </button>
                ) : null}
              </>
            }
          />
        ) : null}
        {phase === 'done' ? (
          <button type="button" className="btn btn-primary btn-sm" onClick={restart}>
            New line
          </button>
        ) : null}
      </div>
    </div>
  )
}

export function PrepPage() {
  const prefs = useMemo(() => loadImportPreferences(), [])
  const [name, setName] = useState('')
  const [perfTypes, setPerfTypes] = useState<PerfType[]>(['blitz', 'rapid'])
  const [busy, setBusy] = useState(false)
  const [log, setLog] = useState<{ text: string; tone: StatusTone } | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [opponentColor, setOpponentColor] = useState<Color>('white')
  const [tab, setTab] = useState<Tab>('explorer')

  const opponents = useLiveQuery(
    async () => (await db.opponents.toArray()).sort((a, b) => b.fetchedAt - a.fetchedAt),
    [],
  )
  const current = opponents?.find((o) => o.username === selected) ?? opponents?.[0] ?? null
  const games = useLiveQuery(
    async (): Promise<OpponentGameRow[]> =>
      current ? db.opponentGames.where('opponent').equals(current.username).toArray() : [],
    [current?.username, current?.fetchedAt],
  )

  const tree = useMemo(
    () => buildPositionTree((games ?? []).filter((g) => g.color === opponentColor)),
    [games, opponentColor],
  )
  const gamesForColor = (games ?? []).filter((g) => g.color === opponentColor).length

  async function fetchOpponent() {
    const n = name.trim()
    if (!n) {
      setLog({ text: 'Enter a Lichess username.', tone: 'error' })
      return
    }
    if (perfTypes.length === 0) {
      setLog({ text: 'Select one time control or more.', tone: 'error' })
      return
    }
    setBusy(true)
    setLog({ text: `Fetching the last ${OPPONENT_MAX_GAMES} games of ${n}…`, tone: 'neutral' })
    try {
      const count = await importOpponent(n, perfTypes)
      setSelected(n.toLowerCase())
      setLog({ text: `Saved ${count} games of ${n}.`, tone: count > 0 ? 'success' : 'warning' })
    } catch (e) {
      captureException('prep.fetch', e)
      setLog({ text: `Could not fetch the games. ${e instanceof Error ? e.message : String(e)}`, tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-5">
      <h1 className="font-display text-[22px] leading-none font-bold">Opponent prep</h1>

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span>Lichess username</span>
          <input
            className="input input-sm w-48"
            value={name}
            disabled={busy}
            placeholder="Fredric999"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void fetchOpponent()
            }}
          />
        </label>
        <fieldset className="flex flex-wrap items-center gap-3 pb-1.5 text-sm">
          {PERF_TYPES.map((p) => (
            <label key={p} className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                className="checkbox checkbox-primary checkbox-xs"
                checked={perfTypes.includes(p)}
                disabled={busy}
                onChange={(e) =>
                  setPerfTypes((list) => (e.target.checked ? [...list, p] : list.filter((x) => x !== p)))
                }
              />
              {p}
            </label>
          ))}
        </fieldset>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void fetchOpponent()}>
          Fetch last {OPPONENT_MAX_GAMES} games
        </button>
      </div>
      {log ? <StatusLine tone={log.tone}>{log.text}</StatusLine> : null}

      {opponents && opponents.length > 0 && current ? (
        <>
          <div className="flex flex-wrap items-center gap-3 border-t border-base-300 pt-4">
            <select
              className="select select-sm w-auto"
              value={current.username}
              onChange={(e) => setSelected(e.target.value)}
            >
              {opponents.map((o) => (
                <option key={o.username} value={o.username}>
                  {o.displayName} ({o.gameCount} games, {o.perfTypes.join(', ')})
                </option>
              ))}
            </select>
            <div className="join">
              {(['white', 'black'] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`btn btn-sm join-item ${opponentColor === c ? 'btn-primary' : 'btn-outline'}`}
                  onClick={() => setOpponentColor(c)}
                >
                  {current.displayName} as {c === 'white' ? 'White' : 'Black'}
                </button>
              ))}
            </div>
            <div className="join">
              {(['explorer', 'drill'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  className={`btn btn-sm join-item ${tab === t ? 'btn-primary' : 'btn-outline'}`}
                  onClick={() => setTab(t)}
                >
                  {t === 'explorer' ? 'Report' : 'Drill'}
                </button>
              ))}
            </div>
            <span className="font-mono text-xs text-base-content/60">
              {gamesForColor} games · fetched {new Date(current.fetchedAt).toLocaleDateString()}
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => {
                if (confirm(`Delete the saved games of ${current.displayName}?`)) {
                  void deleteOpponent(current.username)
                  setSelected(null)
                }
              }}
            >
              Delete
            </button>
          </div>
          {gamesForColor === 0 ? (
            <p className="text-sm text-base-content/60">No games with {current.displayName} as this colour.</p>
          ) : tab === 'explorer' ? (
            <Explorer
              key={`${current.username}-${current.fetchedAt}-${opponentColor}`}
              tree={tree}
              opponentColor={opponentColor}
              opponentName={current.displayName}
            />
          ) : (
            <Drill
              key={`${current.username}-${current.fetchedAt}-${opponentColor}`}
              tree={tree}
              opponentColor={opponentColor}
              opponentName={current.displayName}
              thresholdPawns={prefs.evalThresholdPawns}
            />
          )}
        </>
      ) : null}
    </section>
  )
}
