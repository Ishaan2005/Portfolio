import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Download,
  Loader2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  GlobalWorkerOptions,
  RenderingCancelledException,
  getDocument,
  type PDFDocumentProxy,
  type RenderTask,
} from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  RESUME_DOWNLOAD_FILENAME,
  getCacheBustedResumeUrl,
} from '../data/portfolioData';

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface ResumeProps {
  isOpen: boolean;
  onClose: () => void;
  onSay?: (text: string) => void;
}

const MIN_ZOOM = 0.6;
const MAX_ZOOM = 2.2;
const ZOOM_STEP = 0.2;

function ResumeModalViewer({
  onClose,
  onSay,
}: {
  onClose: () => void;
  onSay?: (text: string) => void;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRefs = useRef<(HTMLCanvasElement | null)[]>([]);
  const [pdfUrl] = useState(() => getCacheBustedResumeUrl());

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [basePageWidth, setBasePageWidth] = useState(0);
  const [containerWidth, setContainerWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState(false);

  // Close on Escape and lock background scroll while preserving scroll position
  useEffect(() => {
    const previousActive = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
      previousActive?.focus?.({ preventScroll: true });
    };
  }, [onClose]);

  // Measure viewer container width for responsive desktop/mobile fitting
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;

    const updateWidth = () => {
      setContainerWidth(el.clientWidth);
    };
    updateWidth();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateWidth, { passive: true });
      return () => window.removeEventListener('resize', updateWidth);
    }

    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Load the cache-busted PDF from Supabase Storage when modal opens
  useEffect(() => {
    let cancelled = false;

    const loadingTask = getDocument({
      url: pdfUrl,
      withCredentials: false,
    });

    loadingTask.promise
      .then(async (doc) => {
        if (cancelled) {
          await doc.cleanup();
          return;
        }
        const firstPage = await doc.getPage(1);
        if (cancelled) {
          await doc.cleanup();
          return;
        }
        const unscaledViewport = firstPage.getViewport({ scale: 1 });
        setBasePageWidth(unscaledViewport.width);
        setNumPages(doc.numPages);
        setPdfDoc(doc);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message =
          err instanceof Error && err.message
            ? err.message
            : 'Unable to load the resume PDF right now.';
        setError(message);
        setLoading(false);
      });

    return () => {
      cancelled = true;
      void loadingTask.destroy().catch(() => {});
    };
  }, [pdfUrl]);

  // Compute responsive base scale so 100% fits cleanly on mobile & desktop
  const horizontalPadding = containerWidth > 0 && containerWidth < 600 ? 20 : 40;
  const targetWidth =
    containerWidth > 0
      ? Math.min(820, Math.max(240, containerWidth - horizontalPadding))
      : 720;
  const fitScale = basePageWidth > 0 ? targetWidth / basePageWidth : 1;
  const effectiveScale = fitScale * zoom;

  // Render all PDF pages to high-DPI canvases whenever scale or document changes
  useEffect(() => {
    if (!pdfDoc || numPages === 0 || basePageWidth === 0) return;

    let cancelled = false;
    const activeTasks: RenderTask[] = [];

    const renderPages = async () => {
      const outputScale = Math.min(window.devicePixelRatio || 1, 2);

      for (let pageNumber = 1; pageNumber <= numPages; pageNumber++) {
        if (cancelled) break;
        const canvas = canvasRefs.current[pageNumber - 1];
        if (!canvas) continue;

        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) break;

        const viewport = page.getViewport({ scale: effectiveScale });
        const cssWidth = Math.floor(viewport.width);
        const cssHeight = Math.floor(viewport.height);

        canvas.width = Math.max(1, Math.floor(viewport.width * outputScale));
        canvas.height = Math.max(1, Math.floor(viewport.height * outputScale));
        canvas.style.width = `${cssWidth}px`;
        canvas.style.height = `${cssHeight}px`;

        const transform =
          outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined;

        const task = page.render({
          canvas,
          viewport,
          transform,
        });
        activeTasks.push(task);

        try {
          await task.promise;
        } catch (err: unknown) {
          if (err instanceof RenderingCancelledException || cancelled) {
            return;
          }
          throw err;
        }
      }
    };

    renderPages().catch((err: unknown) => {
      if (cancelled) return;
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Failed to render resume PDF.';
      setError(message);
    });

    return () => {
      cancelled = true;
      for (const task of activeTasks) {
        task.cancel();
      }
    };
  }, [pdfDoc, numPages, basePageWidth, effectiveScale]);

  const handleZoomOut = useCallback(() => {
    setZoom((prev) =>
      Math.max(MIN_ZOOM, Math.round((prev - ZOOM_STEP) * 100) / 100)
    );
  }, []);

  const handleZoomIn = useCallback(() => {
    setZoom((prev) =>
      Math.min(MAX_ZOOM, Math.round((prev + ZOOM_STEP) * 100) / 100)
    );
  }, []);

  const handleDownload = useCallback(async () => {
    if (downloading) return;
    setDownloading(true);
    const freshUrl = getCacheBustedResumeUrl();

    try {
      const response = await fetch(freshUrl, { cache: 'no-store' });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const blob = await response.blob();
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = RESUME_DOWNLOAD_FILENAME;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
      onSay?.(`Downloaded ${RESUME_DOWNLOAD_FILENAME}`);
    } catch {
      window.open(freshUrl, '_blank', 'noopener,noreferrer');
      onSay?.('Opened resume PDF');
    } finally {
      setDownloading(false);
    }
  }, [downloading, onSay]);

  return (
    <div
      className="bkm-lb bkm-resume-lb"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bkm-resume-modal-title"
      onClick={onClose}
    >
      <div
        className="bkm-modal-sheet bkm-resume-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bkm-resume-topbar">
          <div className="bkm-mono bkm-resume-status">
            <span id="bkm-resume-modal-title">{RESUME_DOWNLOAD_FILENAME}</span>
            <span>·</span>
            <span aria-live="polite">{Math.round(zoom * 100)}%</span>
          </div>

          <div
            className="bkm-resume-controls"
            role="group"
            aria-label="Resume viewer controls"
          >
            <button
              type="button"
              className="bkm-btn bkm-btn-secondary bkm-resume-ctrl"
              onClick={handleZoomOut}
              disabled={zoom <= MIN_ZOOM || loading || !!error}
              aria-label="Zoom out resume"
              data-cursor="Zoom Out"
            >
              <ZoomOut size={15} aria-hidden="true" />
              <span>Zoom Out</span>
            </button>

            <button
              type="button"
              className="bkm-btn bkm-btn-secondary bkm-resume-ctrl"
              onClick={handleZoomIn}
              disabled={zoom >= MAX_ZOOM || loading || !!error}
              aria-label="Zoom in resume"
              data-cursor="Zoom In"
            >
              <ZoomIn size={15} aria-hidden="true" />
              <span>Zoom In</span>
            </button>

            <button
              type="button"
              className="bkm-btn bkm-btn-cobalt bkm-resume-ctrl"
              onClick={handleDownload}
              disabled={downloading}
              aria-label="Download resume PDF"
              data-cursor="Download"
            >
              <Download size={15} aria-hidden="true" />
              <span>{downloading ? 'Downloading...' : 'Download'}</span>
            </button>
          </div>

          <button
            type="button"
            className="bkm-lbbtn bkm-resume-close"
            style={{ background: 'var(--tomato)', color: 'var(--cream)' }}
            aria-label="Close resume"
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div ref={viewportRef} className="bkm-resume-viewport">
          {loading && (
            <div className="bkm-resume-state" role="status" aria-live="polite">
              <Loader2
                size={24}
                style={{
                  animation: 'bkm-turn 0.9s linear infinite',
                  color: 'var(--blue)',
                }}
                aria-hidden="true"
              />
              <span className="bkm-mono">Loading latest resume PDF...</span>
            </div>
          )}

          {!loading && error && (
            <div className="bkm-resume-state bkm-resume-error" role="alert">
              <AlertCircle
                size={24}
                style={{ color: 'var(--tomato)' }}
                aria-hidden="true"
              />
              <p style={{ fontWeight: 700, fontSize: 14 }}>
                Could not display the resume preview ({error}). Use Download
                above to save the PDF.
              </p>
            </div>
          )}

          {!loading && !error && numPages > 0 && (
            <div className="bkm-resume-pages">
              {Array.from({ length: numPages }, (_, index) => (
                <div key={index + 1} className="bkm-resume-page">
                  <canvas
                    ref={(el) => {
                      canvasRefs.current[index] = el;
                    }}
                    aria-label={`Resume page ${index + 1} of ${numPages}`}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function Resume({ isOpen, onClose, onSay }: ResumeProps) {
  if (!isOpen) return null;
  return <ResumeModalViewer onClose={onClose} onSay={onSay} />;
}
