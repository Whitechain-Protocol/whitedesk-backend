/**
 * File MIME types and categorization utility for WhiteDesk
 * Supports:
 * - Images: JPG, JPEG, PNG, WEBP, GIF, BMP, SVG, HEIC
 * - Documents: PDF, DOC, DOCX, XLS, XLSX, PPT, PPTX, TXT, CSV, RTF
 */

export const EXTENSION_MIME_MAP: Record<string, string> = {
  // Images
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  heic: 'image/heic',

  // Documents & Office
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  odt: 'application/vnd.oasis.opendocument.text',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odp: 'application/vnd.oasis.opendocument.presentation',
  txt: 'text/plain',
  csv: 'text/csv',
  rtf: 'application/rtf',

  // Audio
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  aac: 'audio/aac',
  flac: 'audio/flac',
  opus: 'audio/opus',

  // Video
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
  '3gp': 'video/3gpp',

  // Archives
  zip: 'application/zip',
  rar: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed',
  tar: 'application/x-tar',
  gz: 'application/gzip',

  // Code / Structured Text
  json: 'application/json',
  xml: 'application/xml',
  html: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  ts: 'text/typescript',
  md: 'text/markdown',
  log: 'text/plain',
};

export type FileCategory =
  | 'diagnostic'
  | 'image'
  | 'pdf'
  | 'word'
  | 'excel'
  | 'powerpoint'
  | 'audio'
  | 'video'
  | 'archive'
  | 'code'
  | 'other';

export function getFileExtension(fileName?: string | null): string {
  if (!fileName) return '';
  const clean = fileName.trim().split('?')[0].split('#')[0];
  const parts = clean.split('.');
  return parts.length > 1 ? parts.pop()!.toLowerCase() : '';
}

export function getFileMimeType(fileName?: string | null, fallbackMime?: string | null): string {
  const ext = getFileExtension(fileName);
  if (ext && EXTENSION_MIME_MAP[ext]) {
    return EXTENSION_MIME_MAP[ext];
  }
  return fallbackMime || 'application/octet-stream';
}

export function isImageFile(fileName?: string | null, mimeType?: string | null, rawData?: string | null): boolean {
  const ext = getFileExtension(fileName);
  if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'heic'].includes(ext)) {
    return true;
  }
  if (mimeType && mimeType.toLowerCase().startsWith('image/')) {
    return true;
  }
  if (rawData && typeof rawData === 'string') {
    if (rawData.startsWith('data:image/')) return true;
    // Base64 JPEG header starts with /9j/
    if (rawData.startsWith('/9j/')) return true;
    // Base64 PNG header starts with iVBORw0KGgo
    if (rawData.startsWith('iVBORw0KGgo')) return true;
  }
  return false;
}

export function getFileCategory(
  fileName?: string | null,
  mimeType?: string | null,
  rawData?: string | null,
  explicitType?: string | null
): FileCategory {
  const lowerName = (fileName || '').toLowerCase();
  const ext = getFileExtension(fileName);
  const mime = (mimeType || '').toLowerCase();

  if (explicitType === 'diagnostic' || lowerName.includes('diagnostics.whitedesk')) {
    return 'diagnostic';
  }
  if (isImageFile(fileName, mimeType, rawData)) {
    return 'image';
  }
  if (ext === 'pdf' || mime === 'application/pdf') {
    return 'pdf';
  }
  if (['doc', 'docx', 'rtf', 'odt'].includes(ext) || mime.includes('msword') || mime.includes('wordprocessingml') || mime.includes('opendocument.text')) {
    return 'word';
  }
  if (['xls', 'xlsx', 'csv', 'ods'].includes(ext) || mime.includes('ms-excel') || mime.includes('spreadsheet') || mime === 'text/csv') {
    return 'excel';
  }
  if (['ppt', 'pptx', 'odp'].includes(ext) || mime.includes('powerpoint') || mime.includes('presentation')) {
    return 'powerpoint';
  }
  if (['mp3', 'wav', 'm4a', 'ogg', 'aac', 'flac', 'wma', 'opus'].includes(ext) || mime.startsWith('audio/')) {
    return 'audio';
  }
  if (['mp4', 'mov', 'avi', 'mkv', 'webm', '3gp', 'm4v'].includes(ext) || mime.startsWith('video/')) {
    return 'video';
  }
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'].includes(ext) || mime.includes('zip') || mime.includes('rar') || mime.includes('tar') || mime.includes('compressed')) {
    return 'archive';
  }
  if (['txt', 'json', 'xml', 'js', 'ts', 'tsx', 'jsx', 'html', 'css', 'md', 'log', 'yml', 'yaml', 'sql', 'py', 'java', 'sh'].includes(ext) || mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml') {
    return 'code';
  }
  return 'other';
}
