import { useState } from 'react';
import { FileText, FileWarning, Paperclip } from 'lucide-react';
import { Pressable } from '@/components/ui/button';
import { Lightbox } from '@/components/ui/lightbox';
import { formatBytes } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { OutboundFile } from '@/lib/activity-feed';
import type { SlackFile } from '@/types';

export function isImageMime(mimetype: string): boolean {
  return mimetype.startsWith('image/');
}

export function fileHref(agentId: string, fileId: string): string {
  return `/api/agents/${encodeURIComponent(agentId)}/files/${encodeURIComponent(fileId)}`;
}

export function slackThumbHref(agentId: string, fileId: string, size: 360 | 720): string {
  return `/api/agents/${encodeURIComponent(agentId)}/slack-thumb/${encodeURIComponent(fileId)}?size=${size}`;
}

// ---------------------------------------------------------------------------
// Inbound attached files (Slack uploads received by the agent)
// ---------------------------------------------------------------------------

export function AttachedFiles({ files, agentId }: { files: SlackFile[]; agentId: string }) {
  return (
    <div className="mt-1 flex flex-wrap gap-2">
      {files.map((file) => (
        <AttachedFile key={file.id} file={file} agentId={agentId} />
      ))}
    </div>
  );
}

/** A file by its name and size. It opens where there is something to open. */
function FileChip({
  name,
  mimetype,
  sizeBytes,
  href,
}: {
  name: string;
  mimetype: string;
  sizeBytes: number;
  href?: string;
}) {
  const Icon = isImageMime(mimetype) ? Paperclip : FileText;
  const size = formatBytes(sizeBytes);
  const content = (
    <>
      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="shrink-0 text-text-subtle">{size}</span>
    </>
  );
  const title = `${mimetype} · ${size}`;
  if (!href) return <span className={cn(chip, 'text-text-subtle')} title={title}>{content}</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={cn(chip, 'text-text-muted transition-colors hover:border-border-strong hover:text-text')}
      title={title}
    >
      {content}
    </a>
  );
}

const chip =
  'inline-flex max-w-full items-center gap-1.5 rounded-md border border-border-soft bg-surface-raised px-2 py-1 type-meta';
const thumb = 'block max-w-full overflow-hidden rounded-lg border border-border-soft transition-colors hover:border-border-strong';
const thumbImage = 'block max-h-32 max-w-56 object-cover';

export function AttachedFile({ file, agentId }: { file: SlackFile; agentId: string }) {
  const href = file.localPath ? fileHref(agentId, file.id) : undefined;
  if (file.downloadError) {
    return (
      <span
        className={cn(chip, 'border-health-error/60 bg-health-error-soft text-health-error')}
        title={file.downloadError}
      >
        <FileWarning className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{file.name}</span>
        <span className="shrink-0">download failed</span>
      </span>
    );
  }
  if (isImageMime(file.mimetype) && href) {
    return (
      <a href={href} target="_blank" rel="noreferrer" className={thumb} title={`${file.name} · ${formatBytes(file.sizeBytes)}`}>
        <img src={href} alt={file.name} loading="lazy" className={thumbImage} />
      </a>
    );
  }
  return <FileChip name={file.name} mimetype={file.mimetype} sizeBytes={file.sizeBytes} href={href} />;
}

// ---------------------------------------------------------------------------
// Outbound uploaded files (files sent by the agent to Slack)
// ---------------------------------------------------------------------------

export function UploadedFile({ file, agentId }: { file: OutboundFile; agentId: string }) {
  // Slack makes no preview for some pictures (SVG, the odd GIF or HEIC). Those show
  // as a file, like everything that isn't a picture.
  const [thumbFailed, setThumbFailed] = useState(false);
  const [open, setOpen] = useState(false);
  if (!isImageMime(file.mimetype) || thumbFailed)
    return <FileChip name={file.filename} mimetype={file.mimetype} sizeBytes={file.sizeBytes} href={file.permalink} />;
  // Opens here and not in Slack, so reading goes on; Slack has the full size.
  return (
    <>
      <Pressable
        onClick={() => setOpen(true)}
        className={thumb}
        title={`${file.filename} · ${formatBytes(file.sizeBytes)} · click to enlarge`}
      >
        <img
          src={slackThumbHref(agentId, file.fileId, 360)}
          alt={file.filename}
          loading="lazy"
          onError={() => setThumbFailed(true)}
          className={thumbImage}
        />
      </Pressable>
      {open && (
        <Lightbox src={slackThumbHref(agentId, file.fileId, 720)} name={file.filename} onClose={() => setOpen(false)}>
          <span className="truncate">{file.filename}</span>
          <span>{formatBytes(file.sizeBytes)}</span>
          {file.permalink && (
            <a href={file.permalink} target="_blank" rel="noreferrer" className="shrink-0 text-white underline underline-offset-2">
              Open in Slack
            </a>
          )}
        </Lightbox>
      )}
    </>
  );
}
