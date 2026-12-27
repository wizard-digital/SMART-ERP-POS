/**
 * Photo-read lines: how each value was settled, a way to see it on the original photo, and the
 * operator's confirmation for lines the reader could not settle.
 */
import { useEffect, useState } from 'react';
import {
  highlightRegions,
  svgPoints,
  type PhotoField,
  type PhotoLineEvidence,
} from './docIntPhotoEvidence';

const TONE: Record<'selected' | 'line' | 'mark', { stroke: string; fill: string; dash?: string; width: number }> = {
  selected: { stroke: '#0284c7', fill: 'rgba(2,132,199,0.22)', width: 3 },
  line: { stroke: '#0284c7', fill: 'rgba(2,132,199,0.06)', width: 1.5 },
  mark: { stroke: '#dc2626', fill: 'none', dash: '6 4', width: 2 },
};

export function SourceHighlightImage({
  src,
  alt,
  evidence,
  field,
  caption,
}: {
  src: string;
  alt: string;
  evidence: PhotoLineEvidence | null;
  field: PhotoField | null;
  caption: string | null;
}) {
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const photo = evidence?.photo ?? null;
  const sizeOk = !!photo && !!natural && natural.w === photo.width && natural.h === photo.height;
  const regions = evidence && sizeOk ? highlightRegions(evidence, field) : [];
  return (
    <div className="space-y-1">
      <div className="relative">
        <img
          src={src}
          alt={alt}
          style={{ imageOrientation: 'none' }}
          className="max-h-[28rem] w-full object-contain rounded-md border border-stone-200 bg-stone-50"
          onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
        />
        {regions.length ? (
          <svg
            className="pointer-events-none absolute inset-0 h-full w-full"
            viewBox={`0 0 ${photo!.width} ${photo!.height}`}
            preserveAspectRatio="xMidYMid meet"
            data-docint-highlight={field ?? 'line'}
            aria-label="Source region on the photo"
          >
            {regions.map((r) => (
              <polygon
                key={r.key}
                points={svgPoints(r.polygon)}
                fill={TONE[r.tone].fill}
                stroke={TONE[r.tone].stroke}
                strokeWidth={TONE[r.tone].width}
                strokeDasharray={TONE[r.tone].dash}
                vectorEffect="non-scaling-stroke"
                data-docint-region={r.tone}
              >
                <title>{r.label}</title>
              </polygon>
            ))}
          </svg>
        ) : null}
      </div>
      {caption ? <p className="text-xs text-stone-600">{caption}</p> : null}
      {evidence && natural && !sizeOk ? (
        <p className="text-xs text-amber-800">This photo&apos;s size does not match the reading, so its region cannot be shown.</p>
      ) : null}
    </div>
  );
}

/** A scanned PDF's page, rendered as the reader saw it, with the selected line's regions drawn on it. */
export function PdfPageHighlight({
  loadPage,
  page,
  alt,
  evidence,
  field,
  caption,
  onShowWholeDocument,
}: {
  loadPage: (page: number) => Promise<string>;
  page: number;
  alt: string;
  evidence: PhotoLineEvidence | null;
  field: PhotoField | null;
  caption: string | null;
  onShowWholeDocument: () => void;
}) {
  const [state, setState] = useState<{ page: number; url: string | null; failed: boolean }>({ page, url: null, failed: false });
  useEffect(() => {
    let live = true;
    let url: string | null = null;
    setState({ page, url: null, failed: false });
    loadPage(page)
      .then((u) => {
        url = u;
        if (live) setState({ page, url: u, failed: false });
        else URL.revokeObjectURL(u);
      })
      .catch(() => live && setState({ page, url: null, failed: true }));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [loadPage, page]);
  return (
    <div className="space-y-1" data-docint-pdf-page={String(page)}>
      <div className="flex items-center justify-between gap-2 text-xs text-stone-600">
        <span>Page {page}</span>
        <button type="button" className="text-sky-700 underline underline-offset-2 hover:text-sky-900" onClick={onShowWholeDocument}>
          Show whole document
        </button>
      </div>
      {state.url && state.page === page ? (
        <SourceHighlightImage src={state.url} alt={alt} evidence={evidence} field={field} caption={caption} />
      ) : state.failed ? (
        <p className="text-xs text-amber-800">Page {page} could not be shown.</p>
      ) : (
        <p className="text-sm text-stone-500">Loading page {page}…</p>
      )}
    </div>
  );
}
