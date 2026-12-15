import { ImagePlus, Minus, Plus, RotateCcw, UserRound } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  drawPhoto,
  loadPhoto,
  movePhoto,
  type PhotoCrop,
  photoTypes,
} from '../../../lib/agents/photo';
import { Button } from '../../ui/Button';

export function PhotoPreview({ saved, crop }: { saved: string | null; crop: PhotoCrop | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (canvas.current && crop) drawPhoto(canvas.current, crop);
  }, [crop]);
  if (crop)
    return (
      <canvas
        ref={canvas}
        width={320}
        height={320}
        aria-label="Avatar preview"
        className="size-full rounded-full"
      />
    );
  if (saved)
    return <img alt="Current avatar" className="size-full rounded-full object-cover" src={saved} />;
  return (
    <div className="grid size-full place-items-center rounded-full bg-glass-hover text-muted">
      <UserRound aria-hidden="true" className="size-1/3" strokeWidth={1.25} />
    </div>
  );
}

export function PhotoEditor({
  saved,
  crop: draft,
  onChange,
  disabled,
  onLoading,
  onError,
}: {
  saved: string | null;
  crop: PhotoCrop | null;
  onChange: (crop: PhotoCrop) => void;
  disabled: boolean;
  onLoading: (loading: boolean) => void;
  onError: (message: string) => void;
}) {
  const [original, setOriginal] = useState<PhotoCrop | null>(null);
  useEffect(() => {
    if (!saved || draft) return;
    const image = new Image();
    image.src = saved;
    let current = true;
    void image
      .decode()
      .then(() => {
        if (!current) return;
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        canvas.getContext('2d')?.drawImage(image, 0, 0);
        setOriginal({ image: canvas, x: canvas.width / 2, y: canvas.height / 2, zoom: 1 });
      })
      .catch(() => {
        if (current) onError('Choose another photo to edit this avatar.');
      });
    return () => {
      current = false;
    };
  }, [saved, draft, onError]);
  const crop = draft ?? original;
  const picker = useRef<HTMLInputElement>(null);
  const preview = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number; crop: PhotoCrop } | null>(null);
  const [over, setOver] = useState(false);

  useLayoutEffect(() => {
    if (preview.current && crop) drawPhoto(preview.current, crop);
  }, [crop]);

  async function choose(file?: File) {
    if (!file || disabled) return;
    onError('');
    onLoading(true);
    try {
      onChange(await loadPhoto(file));
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Could not load this photo.');
    } finally {
      onLoading(false);
    }
  }

  return (
    <section
      aria-label="Agent photo"
      className={`grid min-h-0 flex-1 mb-18 overflow-auto px-5 pt-5 pb-4 max-sm:py-3 ${over ? 'bg-glass-hover' : ''}`}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (
          !(
            event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)
          )
        )
          setOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        void choose(event.dataTransfer.files[0]);
      }}
    >
      <div className="m-auto grid w-full max-w-sm grid-cols-1 justify-items-center gap-4 text-center max-sm:gap-3">
        <input
          ref={picker}
          type="file"
          aria-label="Photo file"
          className="hidden"
          accept={photoTypes.join(',')}
          disabled={disabled}
          onChange={(event) => {
            void choose(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
        {crop ? (
          <div className="relative aspect-square w-[min(100%,44dvh)] overflow-hidden rounded-panel bg-glass-hover max-sm:w-[min(100%,20dvh)]">
            <canvas
              ref={preview}
              width={768}
              height={768}
              aria-label="Position photo"
              tabIndex={0}
              className="size-full cursor-grab touch-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent active:cursor-grabbing"
              onPointerDown={(event) => {
                if (disabled || !event.isPrimary || event.button !== 0) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                drag.current = { x: event.clientX, y: event.clientY, crop };
              }}
              onPointerMove={(event) => {
                const start = drag.current;
                if (!start || disabled || !event.currentTarget.hasPointerCapture(event.pointerId))
                  return;
                const size = event.currentTarget.getBoundingClientRect().width;
                onChange(
                  movePhoto(
                    start.crop,
                    (event.clientX - start.x) / size,
                    (event.clientY - start.y) / size,
                  ),
                );
              }}
              onLostPointerCapture={() => {
                drag.current = null;
              }}
              onKeyDown={(event) => {
                if (disabled) return;
                const step = event.shiftKey ? 0.1 : 0.02;
                const dx =
                  event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
                const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
                if (!dx && !dy) return;
                event.preventDefault();
                onChange(movePhoto(crop, dx, dy));
              }}
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 rounded-full border border-white/80 shadow-[0_0_0_30rem_rgba(0,0,0,0.6)]"
            />
          </div>
        ) : saved ? (
          <img
            src={saved}
            alt="Current avatar"
            className="aspect-square w-[min(100%,36dvh)] rounded-full object-cover"
          />
        ) : (
          <button
            type="button"
            disabled={disabled}
            onClick={() => picker.current?.click()}
            className="grid aspect-square w-[min(100%,32dvh)] place-items-center rounded-panel border border-dashed border-glass-edge bg-glass-hover text-muted transition-colors hover:bg-glass-press hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
            aria-label="Choose an image"
          >
            <ImagePlus aria-hidden="true" size={42} strokeWidth={1.25} />
          </button>
        )}
        {crop ? (
          <div className="grid w-full gap-2">
            <div className="flex w-full items-center gap-3 text-muted">
              <Minus size={15} aria-hidden="true" />
              <input
                type="range"
                min="1"
                max="4"
                step="0.05"
                className="min-w-0 flex-1 accent-ink"
                aria-label="Zoom"
                value={crop.zoom}
                disabled={disabled}
                onChange={(event) =>
                  onChange(movePhoto({ ...crop, zoom: event.target.valueAsNumber }, 0, 0))
                }
              />
              <Plus size={15} aria-hidden="true" />
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={disabled}
                onClick={() =>
                  onChange({
                    image: crop.image,
                    x: crop.image.width / 2,
                    y: crop.image.height / 2,
                    zoom: 1,
                  })
                }
              >
                <RotateCcw size={14} aria-hidden="true" />
                Reset
              </Button>
            </div>
            <p className="text-sm text-muted">
              Drag the photo or use the arrow keys to position it.
            </p>
          </div>
        ) : null}
        <div className="grid justify-items-center gap-2">
          <Button
            type="button"
            size="field"
            disabled={disabled}
            onClick={() => picker.current?.click()}
          >
            <ImagePlus size={15} aria-hidden="true" />
            {crop || saved ? 'Change photo' : 'Choose photo'}
          </Button>
          {!crop && !saved ? (
            <p className="text-sm text-muted">Or drop a PNG, JPEG, or WebP file here.</p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
