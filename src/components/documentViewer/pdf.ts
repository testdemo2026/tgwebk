/*
 * https://github.com/morethanwords/tweb
 * Copyright (C) 2019-2021 Eduard Kuzmenko
 * https://github.com/morethanwords/tweb/blob/master/LICENSE
 */

export type PdfSource = {
  bytes?: Uint8Array,
  url?: string
};

export type PdfPageHandle = {
  pageNumber: number,
  width: number,
  height: number,
  render: (
    canvas: HTMLCanvasElement,
    scale: number,
    signal: AbortSignal,
    onMeasure?: (width: number, height: number) => void
  ) => Promise<boolean>
};

export type LoadedPdfDocument = {
  pages: PdfPageHandle[],
  destroy: () => Promise<void>
};

// * PDF points are 72 dpi; 96 / 72 brings 100 % ("Actual size") to CSS pixels at 96 dpi (~794 px for A4)
const CSS_UNITS = 96 / 72;
const MAX_CANVAS_PIXELS = 16_777_216;
const MAX_DEVICE_PIXEL_RATIO = 2.5;

type PdfModule = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let pdfModulePromise: Promise<PdfModule>;

async function getPdfModule(): Promise<PdfModule> {
  if(!pdfModulePromise) {
    pdfModulePromise = Promise.all([
      import('pdfjs-dist/legacy/build/pdf.mjs'),
      import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')
    ]).then(([pdfjs, workerAsset]) => {
      if(!pdfjs.GlobalWorkerOptions.workerSrc && typeof workerAsset.default === 'string') {
        pdfjs.GlobalWorkerOptions.workerSrc = workerAsset.default;
      }
      return pdfjs;
    }).catch((err) => {
      pdfModulePromise = undefined;
      throw err;
    });
  }

  return pdfModulePromise;
}

export function isPdfBytes(bytes?: Uint8Array) {
  if(!bytes || bytes.byteLength < 5) return false;
  // * %PDF-
  return bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2D;
}

export async function loadPdfDocument(source: PdfSource, signal: AbortSignal): Promise<LoadedPdfDocument> {
  if(signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const pdfjs = await getPdfModule();
  if(signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const loadingTask = pdfjs.getDocument({
    ...(source.bytes ? {data: source.bytes.slice()} : {url: source.url}),
    useSystemFonts: true,
    useWasm: false
  });

  const abortLoading = () => {
    void loadingTask.destroy().catch(() => {});
  };
  signal.addEventListener('abort', abortLoading, {once: true});

  try {
    const doc = await loadingTask.promise;
    if(signal.aborted) {
      await loadingTask.destroy().catch(() => {});
      throw new DOMException('Aborted', 'AbortError');
    }

    const total = doc.numPages;
    if(!total || total < 1) {
      await loadingTask.destroy().catch(() => {});
      throw new Error('Empty PDF');
    }

    const firstPage = await doc.getPage(1);
    const firstViewport = firstPage.getViewport({scale: CSS_UNITS});
    const defaultWidth = Math.max(1, Math.round(firstViewport.width));
    const defaultHeight = Math.max(1, Math.round(firstViewport.height));

    const cachedPages = new Map<number, Promise<import('pdfjs-dist').PDFPageProxy>>();
    cachedPages.set(1, Promise.resolve(firstPage));

    const getPage = (pageNumber: number) => {
      let existing = cachedPages.get(pageNumber);
      if(!existing) {
        existing = doc.getPage(pageNumber).catch((err) => {
          cachedPages.delete(pageNumber);
          throw err;
        });
        cachedPages.set(pageNumber, existing);
      }
      return existing;
    };

    const pages: PdfPageHandle[] = Array.from({length: total}, (_, index) => {
      const pageNumber = index + 1;
      const handle: PdfPageHandle = {
        pageNumber,
        width: defaultWidth,
        height: defaultHeight,
        async render(canvas, scale, renderSignal, onMeasure) {
          if(renderSignal.aborted) return false;
          const page = await getPage(pageNumber);
          if(renderSignal.aborted) return false;

          const baseViewport = page.getViewport({scale: CSS_UNITS});
          const baseWidth = Math.max(1, Math.round(baseViewport.width));
          const baseHeight = Math.max(1, Math.round(baseViewport.height));
          if(baseWidth !== handle.width || baseHeight !== handle.height) {
            handle.width = baseWidth;
            handle.height = baseHeight;
            onMeasure?.(baseWidth, baseHeight);
          }

          const cssWidth = Math.max(1, baseViewport.width * scale);
          const cssHeight = Math.max(1, baseViewport.height * scale);
          const rawDpr = Math.min(typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1, MAX_DEVICE_PIXEL_RATIO);
          const maxDpr = Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, cssWidth * cssHeight));
          const dpr = Math.max(0.5, Math.min(rawDpr, maxDpr));
          const viewport = page.getViewport({scale: CSS_UNITS * scale * dpr});

          const targetWidth = Math.max(1, Math.floor(viewport.width));
          const targetHeight = Math.max(1, Math.floor(viewport.height));

          // * paint offscreen first so zooming never flashes a blank white sheet
          const scratch = document.createElement('canvas');
          scratch.width = targetWidth;
          scratch.height = targetHeight;
          const context = scratch.getContext('2d', {alpha: false});
          if(!context) return false;

          context.fillStyle = '#ffffff';
          context.fillRect(0, 0, targetWidth, targetHeight);

          const task = page.render({
            canvasContext: context,
            canvas: scratch,
            viewport
          });

          const onAbort = () => {
            task.cancel();
          };
          renderSignal.addEventListener('abort', onAbort, {once: true});

          try {
            await task.promise;
          } catch{
            if(renderSignal.aborted) return false;
            throw new Error('PDF render failed');
          } finally {
            renderSignal.removeEventListener('abort', onAbort);
          }

          if(renderSignal.aborted) return false;
          canvas.width = targetWidth;
          canvas.height = targetHeight;
          const dest = canvas.getContext('2d', {alpha: false});
          if(!dest) return false;
          dest.drawImage(scratch, 0, 0);
          scratch.width = 0;
          scratch.height = 0;
          return true;
        }
      };
      return handle;
    });

    return {
      pages,
      async destroy() {
        signal.removeEventListener('abort', abortLoading);
        cachedPages.clear();
        await loadingTask.destroy().catch(() => {});
      }
    };
  } catch(err) {
    signal.removeEventListener('abort', abortLoading);
    await loadingTask.destroy().catch(() => {});
    throw err;
  }
}
