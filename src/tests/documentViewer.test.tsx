import {afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import {stubComponentGlobals} from '@/tests/helpers/browserGlobals';
import decodeText from '@components/documentViewer/decodeText';
import openDocumentViewer, {
  isPdfDocumentName,
  isTextDocumentName,
  isViewableDocumentName
} from '@components/documentViewer';

function buildMinimalPdf(pageCount = 2): Uint8Array {
  const objects: string[] = [];
  const kids: string[] = [];
  for(let i = 0; i < pageCount; ++i) {
    kids.push(`${3 + i} 0 R`);
  }
  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pageCount} >>\nendobj\n`);
  for(let i = 0; i < pageCount; ++i) {
    objects.push(`${3 + i} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>\nendobj\n`);
  }

  let body = '%PDF-1.4\n';
  const offsets = [0];
  for(const obj of objects) {
    offsets.push(body.length);
    body += obj;
  }
  const xrefOffset = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for(let i = 1; i < offsets.length; ++i) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

beforeAll(() => {
  stubComponentGlobals();
});

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('decodeText', () => {
  it('decodes UTF-8, UTF-8 BOM, UTF-16LE BOM and GB18030', () => {
    const utf8 = new TextEncoder().encode('hello 世界');
    expect(decodeText(utf8)).toBe('hello 世界');

    const bom = new Uint8Array([0xEF, 0xBB, 0xBF, ...utf8]);
    expect(decodeText(bom)).toBe('hello 世界');

    const utf16le = new Uint8Array([0xFF, 0xFE, 0x48, 0x00, 0x69, 0x00]);
    expect(decodeText(utf16le)).toBe('Hi');

    // "中文" in GB18030: D6 D0 CE C4
    const gb = new Uint8Array([0xD6, 0xD0, 0xCE, 0xC4]);
    expect(decodeText(gb)).toBe('中文');
  });
});

describe('isTextDocumentName & isPdfDocumentName', () => {
  it('detects viewable text and PDF documents and excludes unsupported binaries', () => {
    expect(isTextDocumentName('PORTABLE.txt')).toBe(true);
    expect(isTextDocumentName('app.log')).toBe(true);
    expect(isTextDocumentName('config.json')).toBe(true);
    expect(isTextDocumentName('Dockerfile')).toBe(true);
    expect(isTextDocumentName('App.vue')).toBe(true);
    expect(isTextDocumentName('README', 'text/plain')).toBe(true);
    expect(isTextDocumentName('data', 'application/json; charset=utf-8')).toBe(true);
    expect(isTextDocumentName('photo.png', 'image/png')).toBe(false);
    expect(isTextDocumentName('vector.svg', 'image/svg+xml')).toBe(false);
    expect(isTextDocumentName('archive.zip', 'application/zip')).toBe(false);

    expect(isPdfDocumentName('N5-2018.pdf')).toBe(true);
    expect(isPdfDocumentName('scan', 'application/pdf')).toBe(true);
    expect(isPdfDocumentName('PORTABLE.txt')).toBe(false);
    expect(isViewableDocumentName('N5-2018.pdf')).toBe(true);
    expect(isViewableDocumentName('PORTABLE.txt')).toBe(true);
    expect(isViewableDocumentName('archive.zip')).toBe(false);
  });
});

describe('openDocumentViewer', () => {
  it('renders pages, toolbar controls, actions and details dialog', async() => {
    const lines = Array.from({length: 65}, (_, index) => `Line ${index + 1}`).join('\n');
    const bytes = new TextEncoder().encode(lines);
    const onDownload = vi.fn();
    const onForward = vi.fn();
    const onDelete = vi.fn();

    const handle = openDocumentViewer({
      name: 'PORTABLE.txt',
      size: 2150,
      date: 1797219540,
      location: '文件 / 来自：云解压',
      load: async() => ({bytes}),
      onDownload,
      onForward,
      onDelete
    });

    try {
      await vi.waitFor(() => expect(document.querySelectorAll('pre')).toHaveLength(2));
      expect(document.body.textContent).toContain('PORTABLE.txt');
      expect(document.body.textContent).toContain('/ 2');
      expect(document.body.textContent).toContain('Line 1');
      expect(document.body.textContent).toContain('Line 65');

      const zoomIn = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.title === 'DocumentViewer.ZoomIn');
      expect(zoomIn).toBeTruthy();
      zoomIn.click();
      expect(document.body.textContent).toContain('120%');

      const actual = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.title === 'DocumentViewer.ActualSize');
      actual.click();
      expect(document.body.textContent).toContain('100%');

      const downloadBtn = document.querySelector<HTMLButtonElement>('button[title="MediaViewer.Context.Download"]');
      const forwardBtn = document.querySelector<HTMLButtonElement>('button[title="Forward"]');
      const deleteBtn = document.querySelector<HTMLButtonElement>('button[title="Delete"]');
      const infoBtn = document.querySelector<HTMLButtonElement>('button[title="DocumentViewer.ShowDetails"]');

      downloadBtn.click();
      forwardBtn.click();
      deleteBtn.click();
      expect(onDownload).toHaveBeenCalledTimes(1);
      expect(onForward).toHaveBeenCalledTimes(1);
      expect(onDelete).toHaveBeenCalledTimes(1);

      infoBtn.click();
      await vi.waitFor(() => expect(document.querySelector('[aria-label="DocumentViewer.Details"]')).toBeTruthy());
      const details = document.querySelector('[aria-label="DocumentViewer.Details"]');
      expect(details.textContent).toContain('PORTABLE.txt');
      expect(details.textContent).toContain('文件 / 来自：云解压');
    } finally {
      handle.close();
    }
  });

  it('renders multi-page PDF documents with page count, zoom and custom share title', async() => {
    const pdfBytes = buildMinimalPdf(3);
    const onForward = vi.fn();
    const handle = openDocumentViewer({
      name: 'N5-2018年-真题.pdf',
      kind: 'pdf',
      size: 5347737,
      forwardTitle: 'Drive.Share',
      load: async() => ({bytes: pdfBytes, kind: 'pdf'}),
      onForward
    });

    try {
      await vi.waitFor(() => expect(document.querySelectorAll('canvas')).toHaveLength(3), {timeout: 5000});
      expect(document.body.textContent).toContain('N5-2018年-真题.pdf');
      expect(document.body.textContent).toContain('/ 3');

      const shareBtn = document.querySelector<HTMLButtonElement>('button[title="Drive.Share"]');
      expect(shareBtn).toBeTruthy();
      shareBtn.click();
      expect(onForward).toHaveBeenCalledTimes(1);

      const zoomIn = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.title === 'DocumentViewer.ZoomIn');
      zoomIn.click();
      expect(document.body.textContent).toContain('120%');
    } finally {
      handle.close();
    }
  });
});
