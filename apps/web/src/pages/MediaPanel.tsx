import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, type MediaSignature, type Post, type StoredUpload } from '../api';
import { ErrorBox, Spinner } from '../ui';

/** Matches MAX_IMAGE_BYTES in the API; Cloudinary's free plan takes 10 MB. */
const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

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
  /** The bytes that will be uploaded: the original file, or the downscaled one. */
  body: Blob;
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
    body: file,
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
      body: blob,
    };
  } catch {
    return unchanged;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Sends the file straight to the media store with the signature the API minted.
 * The API never sees these bytes, so a big photo no longer has to fit through a
 * JSON body. XMLHttpRequest rather than fetch, so a progress bar can be added
 * without changing this again.
 */
function uploadToStore(signature: MediaSignature, file: PreparedImage): Promise<StoredUpload> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.set('file', file.body, file.filename);
    form.set('api_key', signature.apiKey);
    form.set('timestamp', signature.timestamp);
    form.set('folder', signature.folder);
    form.set('signature', signature.signature);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', signature.uploadUrl);
    xhr.onerror = () =>
      reject(
        new Error(
          'The upload could not reach the image store. Check the connection and try again.',
        ),
      );
    xhr.onload = () => {
      let body: {
        secure_url?: string;
        public_id?: string;
        bytes?: number;
        error?: { message?: string };
      } = {};
      try {
        body = JSON.parse(xhr.responseText) as typeof body;
      } catch {
        body = {};
      }
      if (xhr.status >= 200 && xhr.status < 300 && body.secure_url && body.public_id) {
        resolve({
          publicId: body.public_id,
          url: body.secure_url,
          bytes: body.bytes ?? file.body.size,
        });
        return;
      }
      reject(
        new Error(
          `The image store rejected the upload (${xhr.status}): ${body.error?.message ?? 'no reason given'}`,
        ),
      );
    };
    xhr.send(form);
  });
}

/**
 * Images for the post. The browser downscales the photo, asks the API for a
 * signature, uploads the file straight to the media store, then tells the API
 * what landed. Nothing large passes through the API.
 */
export function MediaPanel({ post, onChange }: { post: Post; onChange: (p?: Post) => void }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const upload = useMutation({
    mutationFn: async (file: File) => {
      const prepared = await prepareImage(file);
      const signature = await api.mediaSignature(post.id);
      const stored = await uploadToStore(signature, prepared);
      return api.registerMedia(post.id, {
        publicId: stored.publicId,
        url: stored.url,
        contentType: prepared.contentType,
        filename: prepared.filename,
        bytes: stored.bytes,
      });
    },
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
      setLocalError('Images are limited to 10 MB.');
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
        PNG, JPEG, WebP or GIF, up to 10 MB. The file goes straight to the image store, is stored
        once, and can be removed any time.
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
