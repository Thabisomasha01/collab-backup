import React from 'react';

export function getFileVisualCategory(fileName = '', mimeType = ''): string {
  const name = fileName.toLowerCase();
  const mime = mimeType.toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime === 'application/pdf') return 'pdf';
  if (mime.includes('spreadsheet') || mime.includes('excel')) return 'sheet';
  if (mime.includes('presentation') || mime.includes('powerpoint')) return 'slides';
  if (mime.includes('word') || mime.includes('document')) return 'doc';
  if (mime.includes('zip') || mime.includes('archive')) return 'archive';
  if (/\.(png|jpe?g|gif|webp|svg|bmp|avif)$/.test(name)) return 'image';
  if (/\.(mp4|webm|mov|avi|mkv)$/.test(name)) return 'video';
  if (/\.(mp3|wav|ogg|m4a|aac|flac)$/.test(name)) return 'audio';
  if (name.endsWith('.pdf')) return 'pdf';
  if (/\.(csv|xlsx?|numbers|ods)$/.test(name) || mime.includes('spreadsheet') || mime.includes('excel')) {
    return 'sheet';
  }
  if (/\.(pptx?|key|odp)$/.test(name)) {
    return 'slides';
  }
  if (/\.(docx?|rtf|odt|txt|md)$/.test(name)) {
    return 'doc';
  }
  if (/\.(zip|rar|7z|tar|gz)$/.test(name)) {
    return 'archive';
  }
  if (/\.(json|js|ts|tsx|jsx|py|html|css|sql|yml|yaml|xml)$/.test(name)) return 'code';
  return 'file';
}

export function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 102.4) / 10} KB`;
  return `${Math.round(bytes / (1024 * 102.4)) / 10} MB`;
}

export const FileTypeIcon: React.FC<{ fileName?: string; mimeType?: string; size?: number }> = ({
  fileName = '',
  mimeType = '',
  size = 18
}) => {
  const category = getFileVisualCategory(fileName, mimeType);
  const colorMap: Record<string, string> = {
    pdf: '#DC2626',
    sheet: '#15803D',
    slides: '#D97706',
    doc: '#2563EB',
    archive: '#7C3AED',
    code: '#0F766E',
    image: '#0284C7',
    video: '#9333EA',
    audio: '#DB2777',
    file: '#475569'
  };
  const stroke = colorMap[category] || colorMap.file;

  if (category === 'pdf') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <path
          fill="#ef5350"
          d="M13 9h5.5L13 3.5zM6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2m4.93 10.44c.41.9.93 1.64 1.53 2.15l.41.32c-.87.16-2.07.44-3.34.93l-.11.04l.5-1.04c.45-.87.78-1.66 1.01-2.4m6.48 3.81c.18-.18.27-.41.28-.66c.03-.2-.02-.39-.12-.55c-.29-.47-1.04-.69-2.28-.69l-1.29.07l-.87-.58c-.63-.52-1.2-1.43-1.6-2.56l.04-.14c.33-1.33.64-2.94-.02-3.6a.85.85 0 0 0-.61-.24h-.24c-.37 0-.7.39-.79.77c-.37 1.33-.15 2.06.22 3.27v.01c-.25.88-.57 1.9-1.08 2.93l-.96 1.8l-.89.49c-1.2.75-1.77 1.59-1.88 2.12c-.04.19-.02.36.05.54l.03.05l.48.31l.44.11c.81 0 1.73-.95 2.97-3.07l.18-.07c1.03-.33 2.31-.56 4.03-.75c1.03.51 2.24.74 3 .74c.44 0 .74-.11.91-.3m-.41-.71l.09.11c-.01.1-.04.11-.09.13h-.04l-.19.02c-.46 0-1.17-.19-1.9-.51c.09-.1.13-.1.23-.1c1.4 0 1.8.25 1.9.35M7.83 17c-.65 1.19-1.24 1.85-1.69 2c.05-.38.5-1.04 1.21-1.69zm3.02-6.91c-.23-.9-.24-1.63-.07-2.05l.07-.12l.15.05c.17.24.19.56.09 1.1l-.03.16l-.16.82z"
        />
      </svg>
    );
  }

  if (category === 'image') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="currentColor"
        color={stroke}
        aria-hidden="true"
      >
        <path d="M9 13V5c0-1.1.9-2 2-2h9c1.1 0 2 .9 2 2v6h-3.43l-1.28-1.74a.14.14 0 0 0-.24 0L15.06 12c-.06.06-.18.07-.24 0l-1.43-1.75a.152.152 0 0 0-.23 0l-2.11 2.66c-.08.09-.01.24.11.24h6.34V15H11c-1.11 0-2-.89-2-2m-3 9v-1H4v1H2V2h2v1h2V2h2.39C7.54 2.74 7 3.8 7 5v8c0 2.21 1.79 4 4 4h4.7c-1.03.83-1.7 2.08-1.7 3.5c0 .53.11 1.03.28 1.5zM4 7h2V5H4zm0 4h2V9H4zm0 4h2v-2H4zm2 4v-2H4v2zm17-6v2h-2v5.5a2.5 2.5 0 0 1-5 0a2.5 2.5 0 0 1 3.5-2.29V13z" />
      </svg>
    );
  }

  if (category === 'audio') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke={stroke}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={1.5}
        aria-hidden="true"
      >
        <path d="M6 16.079a1.5 1.5 0 1 0 3 0a1.5 1.5 0 0 0-3 0m7.5-1.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 0 0-3 0" />
        <path d="M16.5 14.579V9a1.5 1.5 0 0 0-1.864-1.455l-4.5.75A1.5 1.5 0 0 0 9 9.75v6.329" />
        <path d="M22.5 21.75a1.5 1.5 0 0 1-1.5 1.5H3a1.5 1.5 0 0 1-1.5-1.5V2.25A1.5 1.5 0 0 1 3 .75h15a1.5 1.5 0 0 1 1.047.426l3 2.883a1.5 1.5 0 0 1 .453 1.074z" />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={stroke}
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      {category === 'sheet' && (
        <>
          <line x1="8" y1="13" x2="16" y2="13" />
          <line x1="8" y1="17" x2="16" y2="17" />
          <line x1="12" y1="11" x2="12" y2="19" />
        </>
      )}
      {category === 'slides' && (
        <>
          <rect x="7" y="12" width="10" height="6" rx="1" />
          <line x1="12" y1="18" x2="12" y2="21" />
          <line x1="9" y1="21" x2="15" y2="21" />
        </>
      )}
      {category === 'video' && (
        <polygon points="10 11 16 15 10 19 10 11" fill={stroke} stroke="none" />
      )}
      {category === 'archive' && (
        <>
          <rect x="8" y="12" width="8" height="7" rx="1" />
          <line x1="8" y1="14" x2="16" y2="14" />
          <line x1="11" y1="16.5" x2="13" y2="16.5" />
        </>
      )}
      {category === 'code' && (
        <>
          <polyline points="10 13 8 15 10 17" />
          <polyline points="14 13 16 15 14 17" />
        </>
      )}
      {(category === 'doc' || category === 'file') && (
        <>
          <line x1="16" y1="13" x2="8" y2="13" />
          <line x1="16" y1="17" x2="8" y2="17" />
        </>
      )}
    </svg>
  );
};
