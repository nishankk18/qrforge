/**
 * Content forms for file-based types: pdf, images (gallery), video (link or upload), mp3 (audio + cover).
 */
import { parseVideoEmbed } from '@qrforge/shared';
import { useState } from 'react';
import { fileUrl } from '../../../api/client';
import { IconButton, Tabs } from '../../../ui';
import { FileUpload } from '../FileUpload';
import { arr, FormSection, str, TextAreaField, TextField, type FormCtx } from '../fields';
import { moveItem, removeItem } from '../model';
import { autoPrefixUrl } from './basic';

const MAX_IMAGES = 20;

export function PdfForm({ ctx }: { ctx: FormCtx }) {
  return (
    <>
      <FileUpload
        purpose="pdf"
        kind="file"
        label="PDF file"
        fileKey={str(ctx.value, 'fileKey') || null}
        fileName={str(ctx.value, 'fileName') || null}
        buttonLabel="Upload a PDF"
        disabled={ctx.disabled}
        error={ctx.errors.fileKey ?? ctx.errors.fileName}
        onUploaded={(res, file) => ctx.replace((cur) => ({ ...cur, fileKey: res.key, fileName: file.name.slice(0, 200) }))}
        onRemove={() => ctx.replace((cur) => ({ ...cur, fileKey: '', fileName: '' }))}
        hint="You can replace the file later without reprinting the code."
      />
      <TextField ctx={ctx} path="title" label="Title" maxLength={120} placeholder="Spring brochure" />
      <TextAreaField ctx={ctx} path="description" label="Description" maxLength={1000} counter rows={3} />
      <TextField ctx={ctx} path="buttonLabel" label="Button text" maxLength={40} placeholder="Open PDF" />
    </>
  );
}

export function ImagesForm({ ctx }: { ctx: FormCtx }) {
  const keys = arr<string>(ctx.value, 'imageKeys').filter((k) => typeof k === 'string');
  const full = keys.length >= MAX_IMAGES;
  return (
    <>
      <TextField ctx={ctx} path="title" label="Title" required maxLength={120} placeholder="Our space" />
      <TextAreaField ctx={ctx} path="description" label="Description" maxLength={1000} counter rows={2} />
      <FormSection
        title="Images"
        description="Shown in this order. The first image is the cover."
        aside={
          <span className="tabular text-[13px] text-muted">
            {keys.length} of {MAX_IMAGES}
          </span>
        }
      >
        {keys.length > 0 && (
          <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-3">
            {keys.map((key, i) => (
              <li key={`${key}-${i}`} className="flex flex-col overflow-hidden rounded-card border border-line bg-surface">
                <img
                  src={fileUrl(key)}
                  alt={`Image ${i + 1}`}
                  className="aspect-[4/3] w-full bg-paper-2 object-cover"
                  loading="lazy"
                />
                <div className="flex items-center justify-between gap-1 px-1.5 py-1" data-row-toolbar={`images-${i}`}>
                  <span className="pl-1.5 text-[13px] text-muted">
                    {i + 1}
                    {i === 0 ? ' · cover' : ''}
                  </span>
                  <span className="flex">
                    <IconButton
                      label={`Move image ${i + 1} earlier`}
                      icon="chevron-left"
                      size="sm"
                      data-action="up"
                      disabled={ctx.disabled || i === 0}
                      onClick={() => ctx.set('imageKeys', moveItem(keys, i, i - 1))}
                    />
                    <IconButton
                      label={`Move image ${i + 1} later`}
                      icon="chevron-right"
                      size="sm"
                      data-action="down"
                      disabled={ctx.disabled || i === keys.length - 1}
                      onClick={() => ctx.set('imageKeys', moveItem(keys, i, i + 1))}
                    />
                    <IconButton
                      label={`Remove image ${i + 1}`}
                      icon="trash"
                      size="sm"
                      variant="danger"
                      disabled={ctx.disabled}
                      onClick={() => ctx.set('imageKeys', removeItem(keys, i))}
                    />
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
        {!full && (
          <GalleryUploader
            ctx={ctx}
            remaining={MAX_IMAGES - keys.length}
            error={ctx.errors.imageKeys ?? Object.entries(ctx.errors).find(([k]) => k.startsWith('imageKeys.'))?.[1]}
          />
        )}
      </FormSection>
    </>
  );
}

/**
 * Multi-file uploader for the gallery. Uploads finish one after another, so each new key is appended with a
 * functional update against the latest value (never a stale render's copy).
 */
function GalleryUploader({ ctx, remaining, error }: { ctx: FormCtx; remaining: number; error?: string }) {
  return (
    <FileUpload
      purpose="image"
      kind="image"
      label="Add images"
      multiple
      hidePreview
      buttonLabel={`Upload images (up to ${remaining} more)`}
      disabled={ctx.disabled}
      error={error}
      onUploaded={(res) =>
        ctx.replace((cur) => ({
          ...cur,
          imageKeys: [...arr<string>(cur, 'imageKeys'), res.key].slice(0, MAX_IMAGES),
        }))
      }
    />
  );
}

type VideoSource = 'link' | 'upload';

export function VideoForm({ ctx }: { ctx: FormCtx }) {
  const [source, setSource] = useState<VideoSource>(str(ctx.value, 'fileKey') && !str(ctx.value, 'videoUrl') ? 'upload' : 'link');
  const videoUrl = str(ctx.value, 'videoUrl');
  const embed = videoUrl ? parseVideoEmbed(autoPrefixUrl(videoUrl)) : null;

  const choose = (next: VideoSource) => {
    setSource(next);
    // Only one source is used: clear the other so the page shows what the user sees here.
    ctx.replace((cur) => {
      const copy = { ...cur };
      if (next === 'link') delete copy.fileKey;
      else copy.videoUrl = '';
      return copy;
    });
  };

  return (
    <>
      <TextField ctx={ctx} path="title" label="Title" required maxLength={120} placeholder="How we roast" />
      <TextAreaField ctx={ctx} path="description" label="Description" maxLength={1000} counter rows={2} />
      <Tabs<VideoSource>
        label="Video source"
        variant="pills"
        value={source}
        onChange={choose}
        items={[
          {
            id: 'link',
            label: 'YouTube or Vimeo link',
            panel: (
              <TextField
                ctx={ctx}
                path="videoUrl"
                label="Video link"
                required
                inputMode="url"
                maxLength={2048}
                placeholder="https://www.youtube.com/watch?v=…"
                onBlurValue={autoPrefixUrl}
                hint={
                  embed
                    ? `Found a ${embed.provider === 'youtube' ? 'YouTube' : 'Vimeo'} video. It plays right on the page.`
                    : 'Paste the link from the share button or the address bar.'
                }
              />
            ),
          },
          {
            id: 'upload',
            label: 'Upload a video',
            panel: (
              <FileUpload
                purpose="video"
                kind="video"
                label="Video file"
                fileKey={str(ctx.value, 'fileKey') || null}
                fileName="Uploaded video"
                buttonLabel="Upload an MP4 video"
                disabled={ctx.disabled}
                error={ctx.errors.fileKey ?? ctx.errors.videoUrl}
                onUploaded={(res) => ctx.set('fileKey', res.key)}
                onRemove={() => ctx.set('fileKey', undefined)}
              />
            ),
          },
        ]}
      />
    </>
  );
}

export function Mp3Form({ ctx }: { ctx: FormCtx }) {
  return (
    <>
      <FileUpload
        purpose="audio"
        kind="audio"
        label="Audio file"
        fileKey={str(ctx.value, 'fileKey') || null}
        fileName={str(ctx.value, 'title') || 'Audio file'}
        buttonLabel="Upload an MP3"
        disabled={ctx.disabled}
        error={ctx.errors.fileKey}
        onUploaded={(res, file) =>
          ctx.replace((cur) => ({
            ...cur,
            fileKey: res.key,
            // Suggest a title from the file name unless the user already typed one.
            title: str(cur, 'title') || file.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 120),
          }))
        }
        onRemove={() => ctx.set('fileKey', '')}
      />
      <TextField ctx={ctx} path="title" label="Title" required maxLength={120} placeholder="Episode 1" />
      <TextField ctx={ctx} path="artist" label="Artist or show" maxLength={120} />
      <FileUpload
        purpose="image"
        kind="image"
        label="Cover image (optional)"
        fileKey={str(ctx.value, 'coverKey') || null}
        fileName="Cover image"
        buttonLabel="Upload a cover"
        disabled={ctx.disabled}
        error={ctx.errors.coverKey}
        onUploaded={(res) => ctx.set('coverKey', res.key)}
        onRemove={() => ctx.set('coverKey', undefined)}
      />
    </>
  );
}
