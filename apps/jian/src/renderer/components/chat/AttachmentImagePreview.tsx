import { useEffect, useState } from 'react';
import { Overlay } from '../ui/Overlay';

export function AttachmentImagePreview({ file }: { file: File }) {
  const [open, setOpen] = useState(false);
  const [imageUrl, setImageUrl] = useState<string>();

  useEffect(() => {
    const url = URL.createObjectURL(file);
    setImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <>
      <button
        type="button"
        aria-label={`Preview ${file.name}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-control bg-glass-press outline-none transition-[scale] hover:scale-[1.03] focus-visible:outline-2 focus-visible:outline-accent active:scale-95"
      >
        {imageUrl ? (
          <img src={imageUrl} alt="" className="size-full object-cover" draggable={false} />
        ) : null}
      </button>
      {open && imageUrl ? (
        <Overlay open onOpenChange={setOpen} title={file.name} size="page" bodyScrollable={false}>
          <div className="grid place-items-center p-6">
            <img
              src={imageUrl}
              alt={file.name}
              className="max-h-[min(70dvh,44rem,calc(100dvh-10rem))] max-w-full rounded-panel object-contain"
              draggable={false}
            />
          </div>
        </Overlay>
      ) : null}
    </>
  );
}
