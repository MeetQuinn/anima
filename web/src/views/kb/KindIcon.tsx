import { File as FileIcon, FileCode, FileJson, FileText, FileVideo, Globe, Image as ImageIcon } from 'lucide-react';

import type { KbFileKind } from '@shared/kb-file-types';

export function KindIcon({ kind, className }: { kind: KbFileKind; className: string }) {
  switch (kind) {
    case 'markdown':
    case 'text':
      return <FileText className={className} />;
    case 'json':
      return <FileJson className={className} />;
    case 'code':
      return <FileCode className={className} />;
    case 'image':
      return <ImageIcon className={className} />;
    case 'video':
      return <FileVideo className={className} />;
    case 'html':
      return <Globe className={className} />;
    case 'pdf':
      return <FileIcon className={className} />;
    default:
      return <FileIcon className={className} />;
  }
}
