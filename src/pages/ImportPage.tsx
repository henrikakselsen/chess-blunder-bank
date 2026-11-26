import { useLiveQuery } from 'dexie-react-hooks'
import { useState } from 'react'
import { db } from '../db'
import type { ImportBatchRow, ImportMode } from '../db/schema'
import { importPgnText, type ImportProgress } from '../lib/importPgn'
import { defaultMinTimeControl } from '../lib/timeControl'
import {
  defaultImportPreferences,
  loadImportPreferences,
  saveImportPreferences,
  type ImportPreferences,
} from '../lib/importPreferences'
import { fetchLichessGamesPgn } from '../lib/fetchPgn'
import { buildLichessGamesProxyUrl, buildLichessGamesUrl } from '../lib/lichessUrl'
import { captureException } from '../lib/errorLog'
import { beginBusy } from '../lib/busy'

const IMPORT_MODE_OPTIONS: { value: ImportMode; label: string; hint: string }[] = [
  {
    value: 'append',
    label: 'Add to existing',
    hint: 'Skip games already imported',
  },
  {
    value: 'update_duplicates',
    label: 'Update duplicates',
    hint: 'Re-scan games that appear in this import',
  },
  {
    value: 'replace_all',
    label: 'Replace all',
    hint: 'Delete all stored games and findings, then import',
  },
]

export function ImportPage() {
  const [prefs, setPrefs] = useState<ImportPreferences>(() => loadImportPreferences())
  const [busy, setBusy] = useState(false)
  const [log, setLog] = useState<string | null>(null)
  const [progress, setProgress] = useState<ImportUiProgress | null>(null)
  const [fromLichess, setFromLichess] = useState(false)

  const importHistory = useLiveQuery(
    () => db.importBatches.orderBy('importedAt').reverse().limit(20).toArray(),
    [],
  )

  function updatePrefs(patch: Partial<ImportPreferences>) {
    setPrefs((p) => ({ ...p, ...patch }))
  }

  function importMeta(username: string) {
    return {
      username,
      maxGames: prefs.max,
      thresholdPawns: prefs.evalThresholdPawns,
    }
  }

  async function runImportFromText(pgn: string, sourceLabel: string, username: string) {
    setBusy(true)
    setLog(null)
    setProgress({ phase: 'parse', current: 0, total: 1 })
    const endBusy = beginBusy()
    try {
      const r = await importPgnText(pgn, username, prefs.evalThresholdPawns, {
        mode: prefs.lastImportMode,
        importMeta: importMeta(username),
        minTimeControl: prefs.minTimeControl2Plus1 ? defaultMinTimeControl : null,
        onProgress: setProgress,
      })
      const lines = [
        `Mode: ${importModeLabel(prefs.lastImportMode)}`,
        `Games seen: ${r.gamesSeen}`,
        `Skipped (non-standard variant): ${r.gamesSkippedVariant}`,
        ...(prefs.minTimeControl2Plus1
          ? [`Skipped (faster than 2+1): ${r.gamesSkippedTimeControl}`]
          : []),
        `Skipped (not your game): ${r.gamesSkippedNotYou}`,
        `Skipped (already imported): ${r.gamesSkippedDuplicate}`,
        `New games imported: ${r.gamesImported}`,
        `Games updated: ${r.gamesUpdated}`,
        `Blunders found: ${r.mistakesAdded}`,
        `Missed mates found: ${r.matesAdded}`,
      ]
      if (r.parseFailed) lines.push('Could not parse PGN.')
      if (r.gamesFailed > 0) lines.push(`Games failed: ${r.gamesFailed}`)
      setLog(lines.join('\n'))
    } catch (e) {
      captureException('import.run', e, { extra: { sourceLabel } })
      setLog('Import failed.')
    } finally {
      endBusy()
      setBusy(false)
      setProgress(null)
    }
  }

  function confirmReplaceAll(): boolean {
    return window.confirm(
      'This will delete all stored games, blunders, and missed mates before importing. Tags are kept. Continue?',
    )
  }

  async function handleFetchAndImport() {
    const username = prefs.lichessUsername.trim()
    if (!username) {
      setLog('Enter your Lichess username.')
      return
    }
    if (!prefs.evals || !prefs.analysed) {
      setLog('Enable both evals and analysed for blunder and mate detection.')
      return
    }
    if (prefs.lastImportMode === 'replace_all' && !confirmReplaceAll()) {
      return
    }

    saveImportPreferences(prefs)

    const query = {
      username,
      max: prefs.max,
      tags: prefs.tags,
      evals: prefs.evals,
      analysed: prefs.analysed,
      clocks: prefs.clocks,
      opening: prefs.opening,
    }
    const url = buildLichessGamesUrl(query)
    const proxyUrl = buildLichessGamesProxyUrl(query)

    setBusy(true)
    setLog(null)
    setFromLichess(true)
    setProgress({ phase: 'fetch', current: 0, total: 1 })
    const endBusy = beginBusy()
    try {
      const pgn = await fetchLichessGamesPgn(url, proxyUrl)
      setProgress({ phase: 'fetch', current: 1, total: 1 })
      await runImportFromText(pgn, url, username)
    } catch (e) {
      captureException('import.fetch', e, { extra: { url } })
      const detail = e instanceof Error ? e.message : String(e)
      setLog(`Could not fetch games from Lichess.\n${detail}`)
      setBusy(false)
      setProgress(null)
    } finally {
      endBusy()
    }
  }

  function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const username = prefs.lichessUsername.trim()
    if (!username) {
      setLog('Enter your Lichess username.')
      return
    }
    if (prefs.lastImportMode === 'replace_all' && !confirmReplaceAll()) {
      e.target.value = ''
      return
    }
    saveImportPreferences(prefs)

    const f = e.target.files?.[0]
    if (!f) return
    setFromLichess(false)
    const reader = new FileReader()
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : ''
      void runImportFromText(text, f.name, username)
    }
    reader.readAsText(f)
    e.target.value = ''
  }

  return (
    <section className="space-y-4">
      <h1 className="font-display text-[22px] leading-none font-bold">Import</h1>
      <p className="max-w-prose text-sm text-base-content/70">
        Fetch analysed games from Lichess. Each import scans for blunders and missed mates in one
        pass. Values are remembered in this browser.
      </p>

      <div className="grid items-start gap-8 pt-2 xl:grid-cols-[minmax(0,32rem)_minmax(0,1fr)]">
      <form
        className="grid max-w-lg gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          void handleFetchAndImport()
        }}
      >
        <label className="grid gap-2">
          <span className="eyebrow">
            <span>Lichess username</span>
          </span>
          <input
            className="input w-full font-mono"
            value={prefs.lichessUsername}
            onChange={(e) => updatePrefs({ lichessUsername: e.target.value })}
            placeholder="henrikakselsen"
            autoComplete="username"
            disabled={busy}
          />
        </label>

        <label className="grid gap-2">
          <span className="eyebrow">
            <span>Max games</span>
          </span>
          <input
            className="input w-full font-mono"
            type="number"
            min={1}
            max={200}
            value={prefs.max}
            onChange={(e) =>
              updatePrefs({
                max: Number.parseInt(e.target.value, 10) || defaultImportPreferences.max,
              })
            }
            disabled={busy}
          />
        </label>

        <label className="flex cursor-pointer items-start gap-3 panel p-4">
          <input
            type="checkbox"
            className="checkbox checkbox-primary checkbox-sm mt-0.5"
            checked={prefs.minTimeControl2Plus1}
            onChange={(e) => updatePrefs({ minTimeControl2Plus1: e.target.checked })}
            disabled={busy}
          />
          <span>
            <span className="font-medium">Only 2+1 or slower</span>
            <span className="text-base-content/70 block text-sm">
              Skip bullet, 2+0, and games without a clock tag. Includes 2+1, 3+2, rapid,
              and correspondence.
            </span>
          </span>
        </label>

        <label className="grid gap-2">
          <span className="eyebrow">
            <span>Blunder threshold (pawns)</span>
          </span>
          <input
            className="input w-full font-mono"
            type="number"
            step="0.1"
            min={0.5}
            value={prefs.evalThresholdPawns}
            onChange={(e) =>
              updatePrefs({
                evalThresholdPawns:
                  Number.parseFloat(e.target.value) || defaultImportPreferences.evalThresholdPawns,
              })
            }
            disabled={busy}
          />
        </label>

        <fieldset className="panel p-4">
          <legend className="eyebrow px-2">Import mode</legend>
          <div className="mt-2 flex flex-col gap-3">
            {IMPORT_MODE_OPTIONS.map((opt) => (
              <label key={opt.value} className="flex cursor-pointer items-start gap-3">
                <input
                  type="radio"
                  name="importMode"
                  className="radio radio-primary radio-sm mt-1"
                  checked={prefs.lastImportMode === opt.value}
                  onChange={() => updatePrefs({ lastImportMode: opt.value })}
                  disabled={busy}
                />
                <span>
                  <span className="font-medium">{opt.label}</span>
                  <span className="text-base-content/70 block text-sm">{opt.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="panel p-4">
          <legend className="eyebrow px-2">Lichess API options</legend>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
            <BoolField
              label="tags"
              checked={prefs.tags}
              onChange={(tags) => updatePrefs({ tags })}
              disabled={busy}
            />
            <BoolField
              label="evals"
              checked={prefs.evals}
              onChange={(evals) => updatePrefs({ evals })}
              disabled={busy}
            />
            <BoolField
              label="analysed"
              checked={prefs.analysed}
              onChange={(analysed) => updatePrefs({ analysed })}
              disabled={busy}
            />
            <BoolField
              label="clocks"
              checked={prefs.clocks}
              onChange={(clocks) => updatePrefs({ clocks })}
              disabled={busy}
            />
            <BoolField
              label="opening"
              checked={prefs.opening}
              onChange={(opening) => updatePrefs({ opening })}
              disabled={busy}
            />
          </div>
        </fieldset>

        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? (
              <>
                <span aria-hidden="true" className="loading loading-spinner loading-sm" />
                Importing…
              </>
            ) : (
              'Import'
            )}
          </button>
          <label className="btn btn-outline">
            Or choose a .pgn file
            <input
              type="file"
              className="hidden"
              accept=".pgn,text/plain"
              onChange={handleFile}
              disabled={busy}
            />
          </label>
        </div>
      </form>

      <div className="grid min-w-0 gap-5">
        {busy && progress ? (
          <ImportProgressPanel progress={progress} fromLichess={fromLichess} />
        ) : null}

        {log ? (
          <pre className="border border-l-[3px] border-base-300 border-l-primary bg-base-100 p-4 font-mono text-[13px] whitespace-pre-wrap">
            {log}
          </pre>
        ) : null}

        <ImportHistoryTable batches={importHistory ?? []} />
      </div>
      </div>
    </section>
  )
}

function ImportHistoryTable({ batches }: { batches: ImportBatchRow[] }) {
  if (batches.length === 0) {
    return (
      <div>
        <h2 className="eyebrow mb-3">Import history</h2>
        <p className="text-base-content/70 text-sm">No imports yet.</p>
      </div>
    )
  }

  return (
    <div>
      <h2 className="eyebrow mb-3">Import history</h2>
      <div className="panel overflow-x-auto [&_td]:whitespace-nowrap [&_th]:font-mono [&_th]:text-[11px] [&_th]:font-medium [&_th]:tracking-widest [&_th]:uppercase">
        <table className="table table-sm">
          <thead>
            <tr>
              <th>When</th>
              <th>Mode</th>
              <th>Games</th>
              <th>Blunders</th>
              <th>Mates</th>
            </tr>
          </thead>
          <tbody>
            {batches.map((b) => (
              <tr key={b.id}>
                <td className="whitespace-nowrap">{formatImportDate(b.importedAt)}</td>
                <td>{importModeLabel(b.mode)}</td>
                <td>
                  {b.gamesImported}
                  {b.gamesUpdated > 0 ? ` + ${b.gamesUpdated} upd` : ''}
                  {b.gamesSkippedDuplicate > 0 ? ` (${b.gamesSkippedDuplicate} skip)` : ''}
                </td>
                <td>{b.mistakesAdded}</td>
                <td>{b.matesAdded}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function importModeLabel(mode: ImportMode): string {
  switch (mode) {
    case 'append':
      return 'Add'
    case 'update_duplicates':
      return 'Update'
    case 'replace_all':
      return 'Replace all'
  }
}

function formatImportDate(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

type ImportUiProgress =
  | ImportProgress
  | { phase: 'fetch'; current: number; total: number }

type StepState = 'done' | 'active' | 'todo'

const PHASE_ORDER: ImportUiProgress['phase'][] = ['fetch', 'parse', 'process']

/** Import progress: a game counter, a moving bar and one row for each step. */
function ImportProgressPanel({
  progress,
  fromLichess,
}: {
  progress: ImportUiProgress
  fromLichess: boolean
}) {
  const percent = progressPercent(progress)
  const phaseIndex = PHASE_ORDER.indexOf(progress.phase)
  const stepState = (phase: ImportUiProgress['phase']): StepState => {
    const i = PHASE_ORDER.indexOf(phase)
    if (i < phaseIndex) return 'done'
    if (i > phaseIndex) return 'todo'
    return progress.current >= progress.total && progress.phase !== 'process' ? 'done' : 'active'
  }
  const processing = progress.phase === 'process'

  return (
    <div role="status" aria-live="polite" className="panel max-w-lg space-y-4 border-l-[3px] border-l-primary p-4">
      <div className="flex items-baseline gap-2">
        <span className="font-display text-3xl leading-none font-bold text-primary tabular-nums">
          {processing ? progress.current : 0}
        </span>
        <span className="font-mono text-[13px] text-base-content/60">
          {processing && progress.total > 0 ? `/ ${progress.total} games` : 'games'}
        </span>
      </div>
      <progress
        className="progress progress-primary progress-striped w-full"
        value={percent}
        max={100}
      />
      <ol className="grid gap-2">
        {fromLichess ? (
          <ImportStep state={stepState('fetch')} label="Fetch games from Lichess" />
        ) : null}
        <ImportStep state={stepState('parse')} label="Read PGN" />
        <ImportStep
          state={stepState('process')}
          label="Find blunders and missed mates"
          count={processing && progress.total > 0 ? `${progress.current} / ${progress.total}` : ''}
        />
      </ol>
      <p className="sr-only">{progressLabel(progress)}</p>
    </div>
  )
}

function ImportStep({ state, label, count = '' }: { state: StepState; label: string; count?: string }) {
  return (
    <li
      className={`grid grid-cols-[1.25rem_1fr_auto] items-center gap-2.5 text-sm ${
        state === 'todo' ? 'text-base-content/50' : state === 'active' ? 'font-semibold' : ''
      }`}
    >
      {state === 'done' ? (
        <span
          aria-hidden="true"
          className="flex size-[18px] items-center justify-center rounded-full bg-success text-[11px] text-success-content"
        >
          ✓
        </span>
      ) : state === 'active' ? (
        <span aria-hidden="true" className="loading loading-spinner loading-sm text-primary" />
      ) : (
        <span aria-hidden="true" className="size-[18px] rounded-full border-2 border-base-300" />
      )}
      <span>{label}</span>
      <span className="font-mono text-xs text-base-content/60 tabular-nums">{count}</span>
    </li>
  )
}

function progressPercent(progress: ImportUiProgress): number {
  if (progress.phase === 'fetch') {
    return progress.current >= progress.total ? 12 : 4
  }
  if (progress.phase === 'parse') {
    return progress.current >= progress.total ? 18 : 14
  }
  const total = Math.max(progress.total, 1)
  return 20 + Math.round((progress.current / total) * 80)
}

function progressLabel(progress: ImportUiProgress): string {
  if (progress.phase === 'fetch') {
    return progress.current >= progress.total
      ? 'Fetched games from Lichess'
      : 'Fetching games from Lichess…'
  }
  if (progress.phase === 'parse') {
    return progress.current >= progress.total ? 'Parsed PGN' : 'Parsing PGN…'
  }
  if (progress.total === 0) return 'Processing games…'
  return `Processing games… ${progress.current} / ${progress.total}`
}

function BoolField({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
}) {
  return (
    <label className="flex cursor-pointer items-center gap-3">
      <input
        type="checkbox"
        className="checkbox checkbox-primary checkbox-sm"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
      />
      <span className="font-mono text-sm">{label}</span>
    </label>
  )
}
