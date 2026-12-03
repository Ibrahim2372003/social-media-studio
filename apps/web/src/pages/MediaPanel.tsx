import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, type Post } from '../api';
import { ErrorBox, Spinner } from '../ui';

const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

function readAsBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('That file could not be read.'));
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

function sizeLabel(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Long edge a photo is scaled down to before it is uploaded.
 */
const MAX_EDGE = 2048;
/** Quality for photos that have no transparency worth keeping. */
const JPEG_QUALITY = 0.85;
/** Files already this small and inside MAX_EDGE are uploaded untouched. */
const SHRINK_ABOVE_BYTES = 1024 * 1024;

interface PreparedImage {
  filename: string;
  contentType: string;
  data: string;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('That image could not be read.'));
    image.src = url;
  });
}

/** True when any pixel is less than fully opaque. */
function hasTransparency(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
): boolean {
  const { data } = context.getImageData(0, 0, width, height);
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 255) return true;
  }
  return false;
}

function withExtension(name: string, extension: string): string {
  const dot = name.lastIndexOf('.');
  return `${dot > 0 ? name.slice(0, dot) : name}.${extension}`;
}

/**
 * Phone photos arrive at 4 to 8 MB, which is slow to upload and more than a post
 * image needs. Scale the long edge down to MAX_EDGE and re-encode: a picture with
 * transparency stays a PNG, an opaque one becomes a JPEG. Animated GIFs and files
 * that are already small are sent as they are.
 */
async function prepareImage(file: File): Promise<PreparedImage> {
  const unchanged: PreparedImage = {
    filename: file.name,
    contentType: file.type,
    data: await readAsBase64(file),
  };
  if (file.type === 'image/gif') return unchanged;

  const url = URL.createObjectURL(file);
  try {
    const image = await loadImage(url);
    const longest = Math.max(image.naturalWidth, image.naturalHeight);
    if (longest <= MAX_EDGE && file.size <= SHRINK_ABOVE_BYTES) return unchanged;

    const scale = Math.min(1, MAX_EDGE / longest);
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return unchanged;
    context.drawImage(image, 0, 0, width, height);

    const keepAlpha = hasTransparency(context, width, height);
    const contentType = keepAlpha ? 'image/png' : 'image/jpeg';
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, contentType, JPEG_QUALITY);
    });
    if (!blob || blob.size >= file.size) return unchanged;

    return {
      filename: withExtension(file.name, keepAlpha ? 'png' : 'jpg'),
      contentType,
      data: await readAsBase64(blob),
    };
  } catch {
    return unchanged;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Images for the post. The browser reads the file and sends it base64 to the
 * API, which stores it in the media storage; nothing here needs a third-party
 * script or a signed upload preset.
 */
export function MediaPanel({ post, onChange }: { post: Post; onChange: (p?: Post) => void }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const upload = useMutation({
    mutationFn: async (file: File) => api.uploadMedia(post.id, await prepareImage(file)),
    onSuccess: () => {
      setLocalError(null);
      void qc.invalidateQueries({ queryKey: ['post', post.id] });
      onChange();
    },
  });

  const remove = useMutation({
    mutationFn: (mediaId: string) => api.deleteMedia(post.id, mediaId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['post', post.id] });
      onChange();
    },
  });

  const media = post.media ?? [];

  function pick(file: File | undefined): void {
    if (!file) return;
    if (!ALLOWED.includes(file.type)) {
      setLocalError('Only PNG, JPEG, WebP or GIF images can be attached.');
      return;
    }
    if (file.size > MAX_BYTES) {
      setLocalError('Images are limited to 5 MB.');
      return;
    }
    setLocalError(null);
    upload.mutate(file);
  }

  return (
    <section
      className="rounded-xl bg-white p-4 ring-1 ring-slate-200"
      aria-label="Media for this post"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">Media</h2>
        <button
          type="button"
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50"
          disabled={upload.isPending}
          onClick={() => input.current?.click()}
        >
          {upload.isPending ? 'Uploading…' : 'Add image'}
        </button>
      </div>
      <input
        ref={input}
        type="file"
        accept={ALLOWED.join(',')}
        className="hidden"
        aria-label="Choose an image"
        onChange={(e) => {
          pick(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <p className="text-xs text-slate-500">
        PNG, JPEG, WebP or GIF, up to 5 MB. The image is stored once and can be removed any time.
      </p>
      {upload.isPending && <Spinner />}
      {localError && <p className="mt-2 text-sm text-red-700">{localError}</p>}
      {upload.isError && (
        <div className="mt-2">
          <ErrorBox error={upload.error} />
        </div>
      )}
      {remove.isError && (
        <div className="mt-2">
          <ErrorBox error={remove.error} />
        </div>
      )}
      {media.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-3">
          {media.map((m) => (
            <li key={m.id} className="w-28">
              <img
                src={m.url}
                alt={m.filename}
                className="h-20 w-28 rounded-lg object-cover ring-1 ring-slate-200"
              />
              <p className="mt-1 truncate text-xs text-slate-600" title={m.filename}>
                {m.filename}
              </p>
              <p className="text-xs text-slate-400">
                {sizeLabel(m.bytes)}
                {m.mock && ' · not uploaded'}
              </p>
              <button
                type="button"
                className="text-xs text-red-700 underline"
                disabled={remove.isPending}
                onClick={() => remove.mutate(m.id)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {media.length === 0 && !upload.isPending && (
        <p className="mt-3 text-sm text-slate-500">No images yet.</p>
      )}
    </section>
  );
}
