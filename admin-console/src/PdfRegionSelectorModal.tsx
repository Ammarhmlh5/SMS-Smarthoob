import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Modal,
  Radio,
  Select,
  Space,
  Spin,
  Typography,
} from 'antd';
import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  CheckOutlined,
  CloseOutlined,
} from '@ant-design/icons';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  RenderTask,
} from 'pdfjs-dist/types/src/display/api';
import pdfWorkerSource from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type { PdfTextDocument } from '../../lib/pdfRegions';
import { extractPdfRegionValues } from '../../lib/pdfTextRows';
import { pdfRegionFromTextBounds } from '../../lib/pdfRegionGeometry';
import type { PdfRegion } from '../../lib/templateMappings';

type Props = {
  open: boolean;
  file: File | null;
  document: PdfTextDocument | null;
  onCancel: () => void;
  onSelect: (region: PdfRegion, values: string[]) => void;
};

type Point = { x: number; y: number };
type DragSelection = { start: Point; current: Point };

function getNormalizedPoint(event: React.PointerEvent<HTMLDivElement>): Point {
  const bounds = event.currentTarget.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
    y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
  };
}

function selectionRegion(drag: DragSelection, scope: PdfRegion['scope']): PdfRegion {
  return {
    left: Math.min(drag.start.x, drag.current.x),
    top: Math.min(drag.start.y, drag.current.y),
    right: Math.max(drag.start.x, drag.current.x),
    bottom: Math.max(drag.start.y, drag.current.y),
    scope,
  };
}

export function PdfRegionSelectorModal({
  open,
  file,
  document,
  onCancel,
  onSelect,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [pdfDocument, setPdfDocument] = useState<PDFDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [pageNumber, setPageNumber] = useState(1);
  const [pageLoading, setPageLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scope, setScope] = useState<'page' | 'rows'>('page');
  const [region, setRegion] = useState<PdfRegion | null>(null);
  const [drag, setDrag] = useState<DragSelection | null>(null);

  useEffect(() => {
    if (!open || !file) return;
    let active = true;
    let loadingTask: PDFDocumentLoadingTask | null = null;
    setPdfDocument(null);
    setPageCount(0);
    setPageNumber(1);
    setRegion(null);
    setDrag(null);
    setError(null);
    pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerSource;

    const loadPdf = async () => {
      try {
        loadingTask = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
        const loaded = await loadingTask.promise;
        if (!active) {
          await loadingTask.destroy();
          return;
        }
        setPdfDocument(loaded);
        setPageCount(loaded.numPages);
      } catch (loadError) {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'تعذر فتح ملف PDF.');
        }
      }
    };

    void loadPdf();
    return () => {
      active = false;
      void loadingTask?.destroy();
    };
  }, [file, open]);

  useEffect(() => {
    if (!pdfDocument) return;
    let active = true;
    let renderTask: RenderTask | undefined;
    setPageLoading(true);
    setError(null);

    const renderPage = async () => {
      try {
        const page = await pdfDocument.getPage(pageNumber);
        const baseViewport = page.getViewport({ scale: 1 });
        const scale = Math.min(1.25, 840 / baseViewport.width, (window.innerWidth - 80) / baseViewport.width);
        const viewport = page.getViewport({ scale: Math.max(scale, 0.2) });
        const canvas = canvasRef.current;
        const context = canvas?.getContext('2d');
        if (!canvas || !context || !active) return;

        const pixelRatio = window.devicePixelRatio || 1;
        canvas.width = Math.ceil(viewport.width * pixelRatio);
        canvas.height = Math.ceil(viewport.height * pixelRatio);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        renderTask = page.render({
          canvas,
          canvasContext: context,
          viewport,
          transform: pixelRatio === 1 ? undefined : [pixelRatio, 0, 0, pixelRatio, 0, 0],
        });
        await renderTask.promise;
      } catch (renderError) {
        if (active) {
          setError(renderError instanceof Error ? renderError.message : 'تعذر عرض صفحة PDF.');
        }
      } finally {
        if (active) setPageLoading(false);
      }
    };

    void renderPage();
    return () => {
      active = false;
      renderTask?.cancel();
    };
  }, [pageNumber, pdfDocument]);

  const activeRegion = drag ? selectionRegion(drag, scope) : region;
  const values = useMemo(
    () => document && activeRegion ? extractPdfRegionValues(document, activeRegion) : [],
    [activeRegion, document],
  );
  const pageText = document?.pages[pageNumber - 1];
  const textOptions = useMemo(
    () => (pageText?.items ?? []).slice(0, 50).map((item, index) => ({
      value: String(index),
      label: item.text,
    })),
    [pageText],
  );
  const hasText = Boolean(document?.pages.some((page) => page.items.length > 0));
  const selectionHasText = values.some((value) => value.trim());

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !pageText?.items.length) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = getNormalizedPoint(event);
    setRegion(null);
    setDrag({ start: point, current: point });
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    setDrag((current) => current
      ? { ...current, current: getNormalizedPoint(event) }
      : null);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const next = selectionRegion(
      { ...drag, current: getNormalizedPoint(event) },
      scope,
    );
    setDrag(null);
    if (next.right - next.left < 0.003 || next.bottom - next.top < 0.003) {
      setRegion(null);
      return;
    }
    setRegion(next);
  };

  const handleTextSelect = (index: string) => {
    if (!pageText) return;
    const item = pageText.items[Number(index)];
    if (item) setRegion(pdfRegionFromTextBounds(pageText, item, scope));
  };

  return (
    <Modal
      open={open}
      title="حدد البيان من المستند"
      onCancel={onCancel}
      footer={null}
      width="min(1000px, calc(100vw - 32px))"
      destroyOnHidden
    >
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Typography.Paragraph type="secondary">
          اسحب حول البيان في الصفحة، أو اختر نصاً من القائمة. اختر «قيمة لكل صف» لاستخراج عمود متكرر من جدول.
        </Typography.Paragraph>
        <Space wrap>
          <Typography.Text strong>طريقة استخراج البيان</Typography.Text>
          <Radio.Group
            optionType="button"
            buttonStyle="solid"
            value={scope}
            options={[
              { label: 'قيمة لكل صفحة', value: 'page' },
              { label: 'قيمة لكل صف', value: 'rows' },
            ]}
            onChange={(event) => {
              setScope(event.target.value);
              setRegion(null);
              setDrag(null);
            }}
          />
        </Space>
        <Space>
          <Button
            icon={<ArrowRightOutlined />}
            aria-label="الصفحة السابقة"
            disabled={pageNumber <= 1}
            onClick={() => setPageNumber((current) => Math.max(1, current - 1))}
          />
          <Typography.Text>{`صفحة ${pageNumber} من ${pageCount || '—'}`}</Typography.Text>
          <Button
            icon={<ArrowLeftOutlined />}
            aria-label="الصفحة التالية"
            disabled={pageNumber >= pageCount}
            onClick={() => setPageNumber((current) => Math.min(pageCount, current + 1))}
          />
        </Space>
        {error ? <Alert type="error" showIcon message={error} /> : null}
        {!hasText && document ? (
          <Alert
            type="warning"
            showIcon
            message="لا يحتوي PDF على نص قابل للتحديد. يلزم OCR للملفات الممسوحة ضوئياً، وهو غير متاح حالياً."
          />
        ) : null}
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          style={{
            position: 'relative',
            width: 'fit-content',
            maxWidth: '100%',
            minHeight: 180,
            margin: '0 auto',
            overflow: 'auto',
            touchAction: 'none',
            background: '#f1f5f3',
            border: '1px solid #dfe7e4',
            cursor: pageText?.items.length ? 'crosshair' : 'default',
          }}
        >
          <canvas
            ref={canvasRef}
            aria-label={`صفحة PDF رقم ${pageNumber}`}
            style={{ display: 'block', maxWidth: '100%' }}
          />
          {activeRegion ? (
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: `${activeRegion.left * 100}%`,
                top: `${activeRegion.top * 100}%`,
                width: `${(activeRegion.right - activeRegion.left) * 100}%`,
                height: `${(activeRegion.bottom - activeRegion.top) * 100}%`,
                border: '2px solid #0f766e',
                background: 'rgba(15, 118, 110, 0.16)',
                pointerEvents: 'none',
              }}
            />
          ) : null}
          {pageLoading ? (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                display: 'grid',
                placeItems: 'center',
                background: 'rgba(255,255,255,0.82)',
              }}
            >
              <Spin />
              <span>جارٍ عرض الصفحة...</span>
            </div>
          ) : null}
        </div>
        {pageText?.items.length ? (
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder="اختيار البيان من قائمة نصوص الصفحة"
            options={textOptions}
            onChange={(value: string | undefined) => {
              if (value !== undefined) handleTextSelect(value);
            }}
          />
        ) : null}
        <Alert
          type={selectionHasText ? 'success' : 'info'}
          showIcon
          message={
            activeRegion
              ? `معاينة القيم المحددة (${values.filter(Boolean).length})`
              : 'القيمة المستخرجة'
          }
          description={
            values.filter(Boolean).slice(0, 3).join(' · ') ||
            'حدد منطقة نصية من صفحة PDF لعرض عينة قبل إضافتها.'
          }
        />
        <Space>
          <Button icon={<CloseOutlined />} onClick={onCancel}>إلغاء</Button>
          <Button
            type="primary"
            icon={<CheckOutlined />}
            disabled={!region || !selectionHasText || pageLoading}
            onClick={() => {
              if (region && document) onSelect(region, extractPdfRegionValues(document, region));
            }}
          >
            استخدام هذا البيان
          </Button>
        </Space>
      </Space>
    </Modal>
  );
}
