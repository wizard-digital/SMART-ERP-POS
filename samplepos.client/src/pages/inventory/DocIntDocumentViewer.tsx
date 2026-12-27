import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Maximize2, Minus, Plus, RotateCw, X } from 'lucide-react';
import type { DocIntelligenceExtractedLine } from '@shared/domain/documentIntelligenceSsot';
import documentIntelligenceApi, { type DocIntPdfPageText } from '../../api/documentIntelligence';
import { highlightRegions, photoLineEvidence, svgPoints, type PhotoField } from './docIntPhotoEvidence';
import { locateTextLine } from './docIntTextLocation';

export interface DocIntSelection {
  lineNo: number;
  field: PhotoField | null;
  seq: number;
}

export function docIntLinePage(
  line: DocIntelligenceExtractedLine | null | undefined,
  field?: PhotoField | null,
): number {
  if (!line) return 1;
  const photo = photoLineEvidence(line);
  if (field === 'batch' || field === 'expiry') {
    const lotPage = line.proposedLots?.find((l) => l.sourcePage != null)?.sourcePage;
    if (lotPage && (!photo || !photo.values.some((v) => v.field === field))) return lotPage;
  }
  if (photo) return photo.page;
  const key = field === 'unit' ? 'uom' : field;
  const prov = line.provenance ?? [];
  const exact = key ? prov.find((p) => p.pageNumber && String(p.fieldPath ?? '').endsWith(`.${key}`)) : undefined;
  return exact?.pageNumber ?? prov.find((p) => p.pageNumber)?.pageNumber ?? line.proposedLots?.find((l) => l.sourcePage)?.sourcePage ?? 1;
}

const TONES = {
  selected: { stroke: '#0284c7', fill: 'rgba(2,132,199,0.25)', width: 3, dash: undefined },
  line: { stroke: '#0284c7', fill: 'rgba(2,132,199,0.06)', width: 1.5, dash: undefined },
  mark: { stroke: '#dc2626', fill: 'none', width: 2, dash: '6 4' },
};

export function DocIntDocumentViewer({
  documentId,
  name,
  mimeType,
  previewUrl,
  previewLoading,
  pageCount,
  lines,
  originalLines,
  selection,
  onClose,
}: {
  documentId: string;
  name: string;
  mimeType: string;
  previewUrl: string | null;
  previewLoading: boolean;
  pageCount: number;
  lines: DocIntelligenceExtractedLine[];
  originalLines?: DocIntelligenceExtractedLine[];
  selection: DocIntSelection | null;
  onClose: () => void;
}) {
  const isPdf = mimeType.includes('pdf');
  const isImage = mimeType.startsWith('image/');
  const selectedLine = selection ? lines.find((l) => Number(l.sourceLineNumber) === selection.lineNo) : undefined;
  const [page, setPage] = useState(() => docIntLinePage(selectedLine, selection?.field));
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [actualPages, setActualPages] = useState<number | null>(null);
  const [loaded, setLoaded] = useState<{ page: number; url: string | null; failed: boolean }>({
    page: 1,
    url: null,
    failed: false,
  });
  const [text, setText] = useState<DocIntPdfPageText | null>(null);
  const [natural, setNatural] = useState<{ url: string; w: number; h: number } | null>(null);
  const [width, setWidth] = useState(400);
  const [retry, setRetry] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const cache = useRef(new Map<number, string>());
  const textCache = useRef(new Map<number, Promise<DocIntPdfPageText>>());

  const loadText = (p: number): Promise<DocIntPdfPageText> => {
    let request = textCache.current.get(p);
    if (!request) {
      request = documentIntelligenceApi.fetchPdfPageText(documentId, p);
      textCache.current.set(p, request);
      request.catch(() => textCache.current.delete(p));
    }
    return request;
  };

  useEffect(() => {
    const pages = cache.current;
    return () => {
      for (const url of pages.values()) URL.revokeObjectURL(url);
      pages.clear();
    };
  }, [documentId]);

  useEffect(() => {
    if (!selection) return;
    const line = lines.find((l) => Number(l.sourceLineNumber) === selection.lineNo);
    setPage(docIntLinePage(line, selection.field));
    // Only a new selection changes the page; saving a correction must not move the viewer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection]);

  useEffect(() => {
    if (!isPdf) return;
    let live = true;
    const cached = cache.current.get(page);
    if (cached) {
      setLoaded({ page, url: cached, failed: false });
    } else {
      setLoaded({ page, url: null, failed: false });
      documentIntelligenceApi
        .fetchPdfPageObjectUrl(documentId, page)
        .then((url) => {
          if (!live) {
            URL.revokeObjectURL(url);
            return;
          }
          cache.current.set(page, url);
          setLoaded({ page, url, failed: false });
        })
        .catch(() => {
          if (live) setLoaded({ page, url: null, failed: true });
        });
    }
    setText(null);
    loadText(page)
      .then((data) => {
        if (!live) return;
        setText(data);
        setActualPages(data.pageCount);
      })
      .catch(() => {
        /* Highlights from stored OCR evidence remain available. */
      });
    return () => {
      live = false;
    };
  }, [documentId, isPdf, page, retry]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setWidth(Math.max(120, el.clientWidth - 16));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const src = isPdf ? (loaded.page === page ? loaded.url : null) : isImage ? previewUrl : null;
  const size = natural && natural.url === src ? natural : null;

  const evidence = useMemo(() => {
    if (!selectedLine) return null;
    const stored = photoLineEvidence(selectedLine);
    if (stored) return stored.page === page || !isPdf ? stored : null;
    if (isPdf && text && text.page === page) {
      const found = locateTextLine(text, selectedLine, lines);
      if (found) return found;
      const original = originalLines?.find((l) => l.sourceLineNumber === selectedLine.sourceLineNumber);
      if (original) return locateTextLine(text, original, originalLines ?? lines);
    }
    if (size) {
      const prov = (selectedLine.provenance ?? []).filter((p) => p.region && (p.pageNumber ?? 1) === page);
      if (prov.length) {
        const map: Record<string, PhotoField> = {
          description: 'description',
          quantity: 'quantity',
          uom: 'unit',
          unitPrice: 'unitPrice',
          lineTotal: 'lineTotal',
        };
        const values = prov.flatMap((p) => {
          const field = map[String(p.fieldPath ?? '').split('.').pop() ?? ''];
          const r = p.region!;
          if (!field) return [];
          return [{
            field,
            label: field,
            basis: 'read' as const,
            originalText: null,
            crossed: false,
            polygon: [
              { x: r.x, y: r.y },
              { x: r.x + r.width, y: r.y },
              { x: r.x + r.width, y: r.y + r.height },
              { x: r.x, y: r.y + r.height },
            ],
          }];
        });
        if (values.length) {
          return {
            status: 'confirmed' as const,
            needsConfirm: false,
            confirmed: false,
            page,
            photo: { width: size.w, height: size.h },
            values,
            marks: [],
            reasons: [],
            notes: [],
          };
        }
      }
    }
    return null;
  }, [selectedLine, page, isPdf, text, lines, originalLines, size]);

  // Some embedded-text extractions record every line as page 1. Find the page that actually
  // contains the selected line, without changing the stored extraction.
  useEffect(() => {
    if (!isPdf || !selection || !selectedLine || photoLineEvidence(selectedLine)) return;
    let live = true;
    const start = docIntLinePage(selectedLine, selection.field);
    void (async () => {
      try {
        const first = await loadText(start);
        const original = originalLines?.find((l) => l.sourceLineNumber === selectedLine.sourceLineNumber);
        const contains = (data: DocIntPdfPageText, exactOnly: boolean) =>
          Boolean(
            locateTextLine(data, selectedLine, lines, exactOnly) ||
              (original && locateTextLine(data, original, originalLines ?? lines, exactOnly)),
          );
        if (contains(first, true) || first.pageCount <= 1) return;
        const pages: DocIntPdfPageText[] = [];
        for (let p = 1; p <= first.pageCount && live; p++) {
          if (p === start) continue;
          const data = await loadText(p);
          if (!live) return;
          pages.push(data);
          if (contains(data, true)) {
            setPage(p);
            return;
          }
        }
        if (contains(first, false)) return;
        const fallback = pages.find((data) => contains(data, false));
        if (fallback) setPage(fallback.page);
      } catch {
        /* The viewer still shows the page recorded by the extraction. */
      }
    })();
    return () => {
      live = false;
    };
    // Search only when the operator selects another line or field.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection, documentId, isPdf]);

  const sizeOk = !!evidence?.photo && !!size && evidence.photo.width === size.w && evidence.photo.height === size.h;
  const regions = useMemo(
    () => (evidence && sizeOk ? highlightRegions(evidence, selection?.field ?? null) : []),
    [evidence, sizeOk, selection?.field],
  );

  const sideways = rotation % 180 !== 0;
  const outerW = width * zoom;
  const ratio = size ? (sideways ? size.h / size.w : size.w / size.h) : 0.707;
  const outerH = outerW / ratio;
  const innerW = sideways ? outerH : outerW;
  const innerH = sideways ? outerW : outerH;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !selection || !evidence?.photo || !regions.length) return;
    const chosen = regions.filter((r) => r.tone === 'selected');
    const target = chosen.length ? chosen : regions.filter((r) => r.tone === 'line');
    const pts = target.flatMap((r) => r.polygon);
    if (!pts.length) return;
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length / evidence.photo.width - 0.5;
    const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length / evidence.photo.height - 0.5;
    const x = cx * innerW;
    const y = cy * innerH;
    const rad = (rotation * Math.PI) / 180;
    const rx = x * Math.cos(rad) - y * Math.sin(rad);
    const ry = x * Math.sin(rad) + y * Math.cos(rad);
    el.scrollTo({
      left: Math.max(0, 8 + outerW / 2 + rx - el.clientWidth / 2),
      top: Math.max(0, 8 + outerH / 2 + ry - el.clientHeight / 2),
    });
  }, [selection, evidence, regions, innerW, innerH, outerW, outerH, rotation]);

  const total = isPdf ? Math.max(1, actualPages ?? pageCount ?? 1) : 1;
  const btn =
    'inline-flex h-8 min-w-8 items-center justify-center rounded border border-stone-200 bg-white px-1.5 text-stone-700 hover:bg-stone-100 disabled:opacity-40';
  const fieldLabel = selection?.field
    ? ({ description: 'Product', quantity: 'Quantity', unit: 'UoM', unitPrice: 'Unit cost', lineTotal: 'Amount', batch: 'Batch', expiry: 'Expiry' } as const)[selection.field]
    : null;

  return (
    <aside className="flex min-w-0 flex-1 flex-col bg-white" aria-label="Original document" data-docint-viewer>
      <div className="docint-viewer-toolbar flex flex-wrap items-center gap-1 border-b border-stone-200 px-2 py-1.5">
        <span className="sr-only">Original document</span>
        <button type="button" className={btn} aria-label="Previous page" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
          <ChevronLeft className="h-4 w-4" />
        </button>
        <label className="flex items-center gap-1 text-xs text-stone-600">
          <span className="sr-only">Page</span>
          <select
            aria-label="Document page"
            className="h-8 rounded border border-stone-200 bg-white px-1 text-xs"
            value={page}
            onChange={(e) => setPage(Number(e.target.value))}
          >
            {Array.from({ length: Math.max(total, page) }, (_, i) => (
              <option key={i + 1} value={i + 1}>
                {i + 1}
              </option>
            ))}
          </select>
          / {total}
        </label>
        <button type="button" className={btn} aria-label="Next page" disabled={page >= total} onClick={() => setPage((p) => Math.min(total, p + 1))}>
          <ChevronRight className="h-4 w-4" />
        </button>
        <button type="button" className={btn} aria-label="Zoom out" disabled={zoom <= 0.5} onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100))}>
          <Minus className="h-4 w-4" />
        </button>
        <button type="button" className={`${btn} px-1 text-xs`} aria-label="Fit to width" title="Fit to width" onClick={() => setZoom(1)}>
          {Math.round(zoom * 100)}%
        </button>
        <button type="button" className={btn} aria-label="Zoom in" disabled={zoom >= 4} onClick={() => setZoom((z) => Math.min(4, Math.round((z + 0.25) * 100) / 100))}>
          <Plus className="h-4 w-4" />
        </button>
        <button type="button" className={btn} aria-label="Rotate clockwise" title="Rotate clockwise" onClick={() => setRotation((r) => (r + 90) % 360)}>
          <RotateCw className="h-4 w-4" />
        </button>
        {previewUrl ? (
          <a className={btn} href={previewUrl} target="_blank" rel="noreferrer" aria-label="Open original in new tab" title="Open original in new tab">
            <Maximize2 className="h-4 w-4" />
          </a>
        ) : null}
        <button type="button" className={btn} aria-label="Collapse document preview" title="Collapse document preview" onClick={onClose}>
          <X className="h-4 w-4" />
        </button>
      </div>
      {selection ? (
        <div className="border-b border-stone-100 px-2 py-1 text-xs text-stone-600" data-docint-viewer-caption>
          Line {selection.lineNo}
          {fieldLabel ? ` · ${fieldLabel}` : ''}
          {size && !regions.length ? ' · No location is available on this page.' : ''}
        </div>
      ) : null}
      <div ref={scrollRef} className="h-[calc(100vh-17rem)] min-h-[24rem] overflow-auto bg-stone-100 p-2" data-docint-viewer-scroll>
        {src ? (
          <div className="relative" style={{ width: outerW, height: size ? outerH : undefined }} data-docint-rotation={rotation} data-docint-viewer-page={page}>
            <div
              style={
                size
                  ? {
                      position: 'absolute',
                      width: innerW,
                      height: innerH,
                      left: '50%',
                      top: '50%',
                      transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
                    }
                  : { position: 'relative', width: '100%' }
              }
            >
              <img
                src={src}
                alt={isPdf ? `${name} page ${page}` : name}
                style={{ imageOrientation: 'none', display: 'block', width: '100%', height: size ? '100%' : 'auto' }}
                className="bg-white"
                onLoad={(e) => setNatural({ url: src, w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                onError={() => setLoaded({ page, url: null, failed: true })}
              />
              {regions.length && evidence?.photo ? (
                <svg
                  className="pointer-events-none absolute inset-0 h-full w-full"
                  viewBox={`0 0 ${evidence.photo.width} ${evidence.photo.height}`}
                  preserveAspectRatio="none"
                  data-docint-highlight={selection?.field ?? 'line'}
                  aria-label="Selected location on the original document"
                >
                  {regions.map((r) => (
                    <polygon
                      key={r.key}
                      points={svgPoints(r.polygon)}
                      fill={TONES[r.tone].fill}
                      stroke={TONES[r.tone].stroke}
                      strokeWidth={TONES[r.tone].width}
                      strokeDasharray={TONES[r.tone].dash}
                      vectorEffect="non-scaling-stroke"
                      data-docint-region={r.tone}
                    />
                  ))}
                </svg>
              ) : null}
            </div>
          </div>
        ) : isPdf && loaded.failed ? (
          <div className="p-4 text-sm text-amber-900">
            Page {page} could not be displayed.{' '}
            <button type="button" className="underline" onClick={() => setRetry((r) => r + 1)}>
              Try again
            </button>
          </div>
        ) : previewLoading || isPdf ? (
          <p className="p-4 text-sm text-stone-500">Loading page {page}…</p>
        ) : (
          <p className="p-4 text-sm text-stone-500">
            A visual preview is not available for this file type.
            {previewUrl ? (
              <>
                {' '}
                <a className="underline" href={previewUrl} download={name}>
                  Download original
                </a>
              </>
            ) : null}
          </p>
        )}
      </div>
    </aside>
  );
}
