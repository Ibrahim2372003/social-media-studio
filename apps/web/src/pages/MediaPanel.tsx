import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, type MediaSignature, type Post, type StoredUpload } from '../api';
import { ErrorBox } from '../ui';

/** Matches MAX_IMAGE_BYTES and MAX_VIDEO_BYTES in the API; Cloudinary's free plan limits. */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const ALLOWED_IMAGES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const ALLOWED_VIDEOS = ['video/mp4'];
/** Both LinkedIn and Instagram stop a post video at 15 minutes. */
const MIN_VIDEO_SECONDS = 3;
const MAX_VIDEO_SECONDS = 15 * 60;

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

interface PreparedMedia {
  filename: string;
  contentType: string;
  /** The bytes that will be uploaded: the original file, or the downscaled one. */
  body: Blob;
  /** Length of a video, read before the upload. Undefined for images. */
  durationSeconds?: number;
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
async function prepareImage(file: File): Promise<PreparedMedia> {
  const unchanged: PreparedMedia = {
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

/** Reads a video's length in seconds without uploading it. */
function readDuration(file: File): Promise<number | undefined> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.onloadedmetadata = () => {
      const seconds = Number.isFinite(video.duration) ? Math.round(video.duration) : undefined;
      URL.revokeObjectURL(url);
      resolve(seconds);
    };
    video.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(undefined);
    };
    video.src = url;
  });
}

/** Videos are uploaded as they are; only images are downscaled. */
async function prepareVideo(file: File): Promise<PreparedMedia> {
  const durationSeconds = await readDuration(file);
  if (
    durationSeconds !== undefined &&
    (durationSeconds < MIN_VIDEO_SECONDS || durationSeconds > MAX_VIDEO_SECONDS)
  ) {
    throw new Error(
      `Videos must run between ${MIN_VIDEO_SECONDS} seconds and ${MAX_VIDEO_SECONDS / 60} minutes.`,
    );
  }
  return { filename: file.name, contentType: file.type, body: file, durationSeconds };
}

/**
 * Sends the file straight to the media store with the signature the API minted.
 * The API never sees these bytes, so a big photo no longer has to fit through a
 * JSON body. XMLHttpRequest rather than fetch, so a progress bar can be added
 * without changing this again.
 */
function uploadToStore(
  signature: MediaSignature,
  file: PreparedMedia,
  onProgress?: (percent: number) => void,
): Promise<StoredUpload> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.set('file', file.body, file.filename);
    form.set('api_key', signature.apiKey);
    form.set('timestamp', signature.timestamp);
    form.set('folder', signature.folder);
    form.set('signature', signature.signature);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', signature.uploadUrl);
    xhr.upload.onprogress = (event) => {
      if (onProgress && event.lengthComputable && event.total > 0) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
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
  const [progress, setProgress] = useState(0);

  const upload = useMutation({
    mutationFn: async (file: File) => {
      const isVideo = file.type.startsWith('video/');
      const prepared = isVideo ? await prepareVideo(file) : await prepareImage(file);
      const signature = await api.mediaSignature(post.id, isVideo ? 'video' : 'image');
      setProgress(0);
      const stored = await uploadToStore(signature, prepared, setProgress);
      return api.registerMedia(post.id, {
        publicId: stored.publicId,
        url: stored.url,
        contentType: prepared.contentType,
        filename: prepared.filename,
        bytes: stored.bytes,
        ...(prepared.durationSeconds !== undefined
          ? { durationSeconds: prepared.durationSeconds }
          : {}),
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
    const isVideo = ALLOWED_VIDEOS.includes(file.type);
    if (!isVideo && !ALLOWED_IMAGES.includes(file.type)) {
      setLocalError('Only PNG, JPEG, WebP or GIF images, or an MP4 video, can be attached.');
      return;
    }
    if (isVideo && file.size > MAX_VIDEO_BYTES) {
      setLocalError('Videos are limited to 100 MB.');
      return;
    }
    if (!isVideo && file.size > MAX_IMAGE_BYTES) {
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
          {upload.isPending ? 'Uploading…' : 'Add media'}
        </button>
      </div>
      <input
        ref={input}
        type="file"
        accept={[...ALLOWED_IMAGES, ...ALLOWED_VIDEOS].join(',')}
        className="hidden"
        aria-label="Choose an image or video"
        onChange={(e) => {
          pick(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <p className="text-xs text-slate-500">
        PNG, JPEG, WebP or GIF up to 10 MB, or an MP4 video up to 100 MB and 15 minutes. The file
        goes straight to the media store, is stored once, and can be removed any time.
      </p>
      {upload.isPending && (
        <div className="mt-2">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full rounded-full bg-violet-500 transition-all"
              style={{ width: `${progress}%` }}
              role="progressbar"
              aria-valuenow={progress}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Upload progress"
            />
          </div>
          <p className="mt-1 text-xs text-slate-500">{progress}%</p>
        </div>
      )}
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
              {m.kind === 'VIDEO' ? (
                <video
                  src={m.url}
                  controls
                  className="h-20 w-28 rounded-lg bg-black object-cover ring-1 ring-slate-200"
                />
              ) : (
                <img
                  src={m.url}
                  alt={m.filename}
                  className="h-20 w-28 rounded-lg object-cover ring-1 ring-slate-200"
                />
              )}
              <p className="mt-1 truncate text-xs text-slate-600" title={m.filename}>
                {m.filename}
              </p>
              <p className="text-xs text-slate-400">
                {sizeLabel(m.bytes)}
                {m.durationSeconds ? ` · ${m.durationSeconds}s` : ''}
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
        <p className="mt-3 text-sm text-slate-500">Nothing attached yet.</p>
      )}
    </section>
  );
}
