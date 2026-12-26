/**
 * Photo-read lines: how each value was settled, a way to see it on the original photo, and the
 * operator's confirmation for lines the reader could not settle.
 */
import { useEffect, useState } from 'react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { cn } from '../../lib/utils';
import {
  basisLabel,
  highlightRegions,
  svgPoints,
  type PhotoField,
  type PhotoLineEvidence,
} from './docIntPhotoEvidence';

export function PhotoLineReview({
  lineNo,
  evidence,
  disabled,
  onShow,
  onConfirm,
  source = 'photo',
}: {
  lineNo: number;
  evidence: PhotoLineEvidence;
  disabled: boolean;
  onShow: (field: PhotoField | null) => void;
  onConfirm: () => void;
  /** What the values were read from: a photo, or a page of a scanned PDF. */
  source?: 'photo' | 'page';
}) {
  const open = evidence.needsConfirm && !evidence.confirmed;
  const noun = source === 'page' ? `page ${evidence.page}` : 'the photo';
  return (
    <div
      className={cn(
        'rounded border p-2 space-y-1.5 text-[11px]',
        open ? 'border-amber-300 bg-amber-50/70' : 'border-stone-100 bg-white',
      )}
      data-docint-photo-line={String(lineNo)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-stone-800">Read from {noun}</span>
        {evidence.needsConfirm ? (
          evidence.confirmed ? (
            <Badge variant="outline" className="border-emerald-300 text-emerald-800">
              Checked by you
            </Badge>
          ) : (
            <Badge variant="outline" className="border-amber-300 text-amber-900">
              Check against {noun}
            </Badge>
          )
        ) : (
          <Badge variant="outline" className="border-emerald-300 text-emerald-800">
            qty × cost = total
          </Badge>
        )}
      </div>
      <ul className="space-y-0.5">
        {evidence.values.map((v) => (
          <li key={v.field} className="flex items-start justify-between gap-2">
            <span className="min-w-0">
              <span className="text-stone-500">{v.label}: </span>
              <span
                className={cn(
                  v.basis !== 'read' ? 'text-amber-900 font-medium' : 'text-stone-700',
                )}
                data-docint-basis={v.basis}
              >
                {v.field === 'description' ? (v.crossed ? 'crossed by a handwritten stroke' : 'read') : basisLabel(v)}
              </span>
            </span>
            <button
              type="button"
              className="shrink-0 whitespace-nowrap text-sky-700 underline underline-offset-2 hover:text-sky-900"
              onClick={() => onShow(v.field)}
              data-docint-show={`${lineNo}.${v.field}`}
            >
              {source === 'page' ? 'Show on page' : 'Show on photo'}
            </button>
          </li>
        ))}
      </ul>
      {evidence.reasons.length ? <p className="text-amber-900">{evidence.reasons.join('; ')}</p> : null}
      {evidence.notes.length ? <p className="text-stone-600">{evidence.notes.join('; ')}</p> : null}
      {open ? (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={onConfirm}
            data-docint-confirm={String(lineNo)}
          >
            {source === 'page' ? 'Values match the page' : 'Values match the photo'}
          </Button>
          <span className="text-stone-600">Wrong value? Correct it with “Correct type or a field”, then confirm.</span>
        </div>
      ) : null}
    </div>
  );
}

const TONE: Record<'selected' | 'line' | 'mark', { stroke: string; fill: string; dash?: string; width: number }> = {
  selected: { stroke: '#0284c7', fill: 'rgba(2,132,199,0.22)', width: 3 },
  line: { stroke: '#0284c7', fill: 'rgba(2,132,199,0.06)', width: 1.5 },
  mark: { stroke: '#dc2626', fill: 'none', dash: '6 4', width: 2 },
};

/**
 * The original photo with the selected line's regions drawn over it. Pixels are shown as stored
 * (no EXIF turn) so they match the coordinates; a size mismatch hides the overlay rather than
 * drawing it in the wrong place.
 */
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
