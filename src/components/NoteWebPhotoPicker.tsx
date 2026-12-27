import { useState } from 'react';
import { Image as ImageIcon, Loader2, Search, X } from 'lucide-react';
import type { WebImageCandidate } from '../types';

interface NoteWebPhotoPickerProps {
  query: string;
  results: WebImageCandidate[];
  loading: boolean;
  error: string | null;
  attachingId: string | null;
  onQueryChange: (value: string) => void;
  onSearch: (query: string) => void;
  onSelect: (candidate: WebImageCandidate) => void;
  onClose: () => void;
}

export function NoteWebPhotoPicker({
  query,
  results,
  loading,
  error,
  attachingId,
  onQueryChange,
  onSearch,
  onSelect,
  onClose,
}: NoteWebPhotoPickerProps) {
  const [failedIds, setFailedIds] = useState<Record<string, boolean>>({});

  return (
    <div
      className="mb-4 rounded-xl border border-slate-900/10 bg-white/60 p-3.5 dark:border-cyan-300/20 dark:bg-[#051126]/60"
      aria-label="Web photo picker"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-sky-200/80">
          <span className="font-semibold text-slate-800 dark:text-sky-100 whitespace-nowrap">
            Web Photos
          </span>
          {!loading && results.length > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums whitespace-nowrap">
                {results.length} found
              </span>
            </>
          )}
          <span aria-hidden="true" className="hidden sm:inline">·</span>
          <span className="hidden sm:inline text-slate-500 dark:text-sky-300/60">
            Click a photo to save it locally in this note
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close photo picker"
          className="rounded-lg p-1 text-slate-500 hover:bg-slate-900/5 hover:text-slate-900 dark:text-sky-200/70 dark:hover:bg-white/10 dark:hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSearch(query);
        }}
        className="mt-2.5 flex items-center gap-2"
      >
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400 dark:text-sky-300/50" />
          <input
            type="text"
            dir="auto"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Search free photos (e.g. neural network, quiet desk, coffee)..."
            className="w-full rounded-lg border border-slate-900/12 bg-white/85 py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-teal-500 focus:outline-none dark:border-cyan-300/20 dark:bg-[#061327]/90 dark:text-sky-50 dark:placeholder:text-sky-300/45"
          />
        </div>
        <button
          type="submit"
          disabled={loading || !query.trim()}
          className="cove-accent-btn inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          {loading && <Loader2 className="h-3 w-3 animate-spin" />}
          <span>Search</span>
        </button>
      </form>

      {error && (
        <p className="mt-2.5 text-xs text-rose-600 dark:text-rose-300" role="alert">
          {error}
        </p>
      )}

      {loading ? (
        <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div key={idx} className="space-y-1.5">
              <div className="aspect-[4/3] w-full animate-pulse rounded-lg bg-slate-200/80 dark:bg-sky-900/40" />
              <div className="h-2.5 w-3/4 animate-pulse rounded bg-slate-200/70 dark:bg-sky-900/30" />
            </div>
          ))}
        </div>
      ) : results.length > 0 ? (
        <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {results.map((candidate) => {
            const isAttaching = attachingId === candidate.id;
            const imgFailed = Boolean(failedIds[candidate.id]);
            return (
              <button
                key={candidate.id}
                type="button"
                disabled={attachingId !== null}
                onClick={() => onSelect(candidate)}
                className="group relative flex flex-col overflow-hidden rounded-lg bg-slate-900/[0.03] text-left cove-transition hover:opacity-95 focus-visible:ring-2 focus-visible:ring-teal-500 disabled:opacity-60 dark:bg-white/[0.04]"
                title={`Attach “${candidate.title}”`}
              >
                <div className="relative aspect-[4/3] w-full overflow-hidden bg-slate-100 dark:bg-slate-900/70">
                  {imgFailed ? (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-gradient-to-br from-slate-100 to-slate-200/80 px-2 text-center text-[11px] text-slate-500 dark:from-slate-800/80 dark:to-sky-950/80 dark:text-sky-300/70">
                      <ImageIcon className="h-5 w-5 opacity-70" />
                      <span className="line-clamp-1">{candidate.title}</span>
                    </div>
                  ) : (
                    <img
                      src={candidate.thumbnailUrl}
                      alt={candidate.title}
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      onError={() =>
                        setFailedIds((prev) => ({ ...prev, [candidate.id]: true }))
                      }
                      className="h-full w-full object-cover cove-transition group-hover:scale-[1.03]"
                    />
                  )}
                  <div
                    className={`absolute inset-0 flex items-center justify-center bg-slate-950/45 text-xs font-medium text-white cove-transition ${
                      isAttaching ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    {isAttaching ? (
                      <span className="inline-flex items-center gap-1.5">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        Saving...
                      </span>
                    ) : (
                      <span>Attach</span>
                    )}
                  </div>
                </div>
                <div className="px-2 py-1.5">
                  <p className="truncate text-[11px] font-medium text-slate-800 dark:text-sky-100">
                    {candidate.title}
                  </p>
                  <p className="truncate text-[10px] text-slate-500 dark:text-sky-300/60">
                    {candidate.credit}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        !error && (
          <p className="mt-3 text-xs text-slate-500 dark:text-sky-200/65">
            No photos found yet — enter a short English visual description and click Search.
          </p>
        )
      )}
    </div>
  );
}
