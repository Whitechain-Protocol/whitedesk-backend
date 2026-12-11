import { useState, useCallback } from 'react';
import { Platform, NativeModules } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import ReactNativeBlobUtil from 'react-native-blob-util';
import { AttachedFile } from '../types';
import { getFileMimeType, isImageFile } from '../utils/fileMimeUtils';
import { i18nService } from '../../../services/i18nService';
import {
  packfileStore,
  parsePackUri,
  parsePackSegUri,
} from '../../../services/vaultEngine/packfileStore';
import { deskVaultDb } from '../../../services/vaultEngine/deskDb';
import { bytesToBase64 } from '../../../services/vaultEngine/vaultKeys';

const MAX_LRU_URI_CACHE = 24;
const _attUriLruCache = new Map<string, string>();

/**
 * Resolves real cumulative byte size across selected attachments without relying solely on Base64 length:
 * 1. Explicit metadata (`size` / `byteLength` / `total_size`)
 * 2. Native filesystem `stat()` for local file URI / path references
 * 3. Decoded byte length of Base64 or raw string/Uint8Array payload
 */
export async function resolveAttachmentsRealTotalBytes(files: Array<Record<string, any>>): Promise<number> {
  if (!Array.isArray(files) || files.length === 0) return 0;
  let total = 0;
  for (const f of files) {
    if (!f) continue;
    const metaSize = Number(f.size ?? f.byteLength ?? f.total_size ?? 0);
    if (Number.isFinite(metaSize) && metaSize > 0) {
      total += metaSize;
      continue;
    }
    const fileRef = String(f.filePath || f.path || f.uri || f.url || '').trim();
    if (fileRef && (fileRef.startsWith('file://') || fileRef.startsWith('/'))) {
      try {
        const stat = await ReactNativeBlobUtil.fs.stat(fileRef.replace(/^file:\/\//, ''));
        const statSize = Number(stat?.size || 0);
        if (statSize > 0) {
          total += statSize;
          continue;
        }
      } catch {}
    }
    const rawData = f.data;
    if (rawData instanceof Uint8Array) {
      total += rawData.byteLength;
    } else if (typeof rawData === 'string' && rawData.length > 0) {
      if (rawData.startsWith('file://') && !rawData.startsWith('file://__wdpack')) {
        try {
          const stat = await ReactNativeBlobUtil.fs.stat(rawData.replace(/^file:\/\//, ''));
          const statSize = Number(stat?.size || 0);
          if (statSize > 0) {
            total += statSize;
            continue;
          }
        } catch {}
      }
      const trimmed = rawData.replace(/^data:[^;]+;base64,/, '').trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        total += trimmed.length;
      } else {
        const pad = trimmed.endsWith('==') ? 2 : trimmed.endsWith('=') ? 1 : 0;
        total += Math.max(0, Math.floor((trimmed.length * 3) / 4) - pad);
      }
    }
  }
  return total;
}

function setLruUri(key: string, uri: string) {
  if (_attUriLruCache.has(key)) {
    _attUriLruCache.delete(key);
  } else if (_attUriLruCache.size >= MAX_LRU_URI_CACHE) {
    const oldestKey = _attUriLruCache.keys().next().value;
    if (oldestKey !== undefined) _attUriLruCache.delete(oldestKey);
  }
  _attUriLruCache.set(key, uri);
}

function detectMimeFromMagicBase64(base64: string, fileName?: string | null, fallback?: string | null): string {
  const extMime = getFileMimeType(fileName, fallback);
  if (extMime && extMime !== 'application/octet-stream') return extMime;
  const head = (base64 || '').slice(0, 24);
  if (head.startsWith('JVBERi0')) return 'application/pdf';
  if (head.startsWith('/9j/')) return 'image/jpeg';
  if (head.startsWith('iVBORw0KGgo')) return 'image/png';
  if (head.startsWith('R0lGOD')) return 'image/gif';
  if (head.startsWith('UklGR')) return 'image/webp';
  if (head.startsWith('UEsDB')) return 'application/zip';
  return fallback || 'application/octet-stream';
}

export function useHelpDeskAttachments() {
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([]);
  const [attachMenuVisible, setAttachMenuVisible] = useState(false);
  const [previewImageUri, setPreviewImageUri] = useState<string | null>(null);
  const [previewFileName, setPreviewFileName] = useState<string | null>(null);

  const attachedFile = attachedFiles[0] || null;

  const setAttachedFile = useCallback((f: AttachedFile | null) => {
    setAttachedFiles(f ? [f] : []);
  }, []);

  const handleRemoveAttachedFile = useCallback((index: number) => {
    setAttachedFiles(prev => prev.filter((_, i) => i !== index));
  }, []);

  const clearAttachments = useCallback(() => {
    setAttachedFiles([]);
  }, []);

  // Format attachments for sending to helpDeskService
  const formatAttachmentForSend = useCallback((files: AttachedFile[]) => {
    if (!files || files.length === 0) return null;
    if (files.length === 1) {
      return {
        data: files[0].data,
        name: files[0].name,
        type: files[0].type,
      };
    }
    return {
      data: JSON.stringify(files),
      name: i18nService.t('helpdesk.multiple_files_count', { count: files.length }),
      type: 'multi',
    };
  }, []);

  // Pick from Camera
  const handlePickCamera = useCallback(async () => {
    setAttachMenuVisible(false);
    try {
      const { status } = await ImagePicker.requestCameraPermissionsAsync();
      if (status !== 'granted') return;
      const res = await ImagePicker.launchCameraAsync({ quality: 0.7, base64: true });
      if (!res.canceled && res.assets && res.assets.length > 0) {
        const asset = res.assets[0];
        const newFile: AttachedFile = {
          data: asset.base64 || '',
          name: 'photo_' + Date.now() + '.jpg',
          type: 'image',
          mimeType: 'image/jpeg',
          url: asset.uri,
        };
        setAttachedFiles(prev => [...prev, newFile]);
      }
    } catch (err) {
      console.warn('[useHelpDeskAttachments] Camera picker error:', err);
    }
  }, []);

  // Pick from Gallery (Android 13+ native Photo Picker needs zero storage permission)
  const handlePickGallery = useCallback(async () => {
    setAttachMenuVisible(false);
    try {
      const isAndroid13Plus = Platform.OS === 'android' && Number(Platform.Version) >= 33;
      if (!isAndroid13Plus) {
        const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (status !== 'granted') return;
      }
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: false,
        allowsMultipleSelection: true,
        quality: 0.7,
        base64: true,
      });
      if (!res.canceled && res.assets && res.assets.length > 0) {
        const newFiles: AttachedFile[] = res.assets.map((asset, idx) => ({
          data: asset.base64 || '',
          name: asset.fileName ? asset.fileName.replace(/\.[^.]+$/, '.jpg') : ('photo_' + (Date.now() + idx) + '.jpg'),
          type: 'image',
          mimeType: 'image/jpeg',
          url: asset.uri,
        }));
        setAttachedFiles(prev => [...prev, ...newFiles]);
      }
    } catch (err) {
      console.warn('[useHelpDeskAttachments] Gallery picker error:', err);
    }
  }, []);

  // Pick Document
  const handlePickDocument = useCallback(async () => {
    setAttachMenuVisible(false);
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: true,
      });
      if (!res.canceled && res.assets && res.assets.length > 0) {
        const newDocs = await Promise.all(
          res.assets.map(async (doc) => {
            const base64Data = await ReactNativeBlobUtil.fs.readFile(doc.uri, 'base64');
            const docName = doc.name || i18nService.t('helpdesk.attachment_file_default');
            const resolvedMime = detectMimeFromMagicBase64(base64Data, docName, doc.mimeType);
            return {
              data: base64Data,
              name: docName,
              type: isImageFile(docName, resolvedMime, base64Data) ? 'image' : 'document',
              mimeType: resolvedMime,
            } as AttachedFile;
          })
        );
        setAttachedFiles(prev => [...prev, ...newDocs]);
      }
    } catch (err) {
      console.warn('[useHelpDeskAttachments] Document picker error:', err);
    }
  }, []);

  const ensureBinaryFile = useCallback(async (dataOrUri: string, targetName: string): Promise<string> => {
    const cleanTargetName = targetName.replace(/[^a-zA-Z0-9._-]/g, '_') || `file_${Date.now()}`;
    const cacheKey = `${cleanTargetName}:${dataOrUri.length}:${dataOrUri.slice(0, 48)}`;
    const cachedUri = _attUriLruCache.get(cacheKey);
    if (cachedUri) {
      try {
        if (await ReactNativeBlobUtil.fs.exists(cachedUri)) {
          setLruUri(cacheKey, cachedUri);
          return cachedUri;
        }
      } catch {}
      _attUriLruCache.delete(cacheKey);
    }
    const outPath = `${ReactNativeBlobUtil.fs.dirs.CacheDir}/${cleanTargetName}`;

    try {
      // 1. Multi-segment Packfile URI (`file://__wdpackseg__/<attId>.<ext>`) -> streaming decrypt to CacheDir
      const segRef = parsePackSegUri(dataOrUri);
      if (segRef) {
        const segments = await deskVaultDb.getAttachmentSegments(segRef.attId);
        if (segments.length > 0) {
          let firstChunk = true;
          await packfileStore.streamDecryptedSegments(
            segments.map((s) => ({
              segmentIndex: s.segment_index,
              packId: s.pack_id,
              byteOffset: s.byte_offset,
              byteLength: s.byte_length,
            })),
            async (plainChunk) => {
              const b64 = bytesToBase64(plainChunk);
              if (firstChunk) {
                await ReactNativeBlobUtil.fs.writeFile(outPath, b64, 'base64');
                firstChunk = false;
              } else {
                await ReactNativeBlobUtil.fs.appendFile(outPath, b64, 'base64');
              }
            }
          );
          setLruUri(cacheKey, outPath);
          return outPath;
        }
      }

      // 2. Single-slice Packfile URI (`file://__wdpack__/<packId>/<offset>/<length>/<attId>.<ext>`) -> pread + AES-GCM decrypt
      const packRef = parsePackUri(dataOrUri);
      if (packRef) {
        const plainBytes = await packfileStore.readDecryptedBytes(
          packRef.packId,
          packRef.byteOffset,
          packRef.byteLength
        );
        await ReactNativeBlobUtil.fs.writeFile(outPath, bytesToBase64(plainBytes), 'base64');
        setLruUri(cacheKey, outPath);
        return outPath;
      }

      if (dataOrUri.startsWith('file://')) {
        const rawPath = dataOrUri.replace('file://', '');
        const exists = await ReactNativeBlobUtil.fs.exists(rawPath);
        if (!exists) return outPath;

        // Check if the file is an ASCII Base64 text file (legacy offload format)
        try {
          const header = await ReactNativeBlobUtil.fs.readFile(rawPath, 'utf8');
          const trimmed = (header || '').trim();
          const isBase64Text =
            trimmed.startsWith('/9j/') ||
            trimmed.startsWith('iVBORw') ||
            trimmed.startsWith('JVBERi') ||
            trimmed.startsWith('UEsDB') ||
            trimmed.startsWith('data:') ||
            /^[A-Za-z0-9+/=]{100,}/.test(trimmed.slice(0, 200));

          if (isBase64Text) {
            const cleanBase64 = trimmed.replace(/^data:[^;]+;base64,/, '').trim();
            await ReactNativeBlobUtil.fs.writeFile(outPath, cleanBase64, 'base64');
            setLruUri(cacheKey, outPath);
            return outPath;
          }
        } catch {
          // If reading as utf8 fails, it's already a native binary file
        }

        // Native binary: copy to CacheDir with proper extension so intent can open it cleanly
        if (rawPath !== outPath) {
          try {
            await ReactNativeBlobUtil.fs.cp(rawPath, outPath);
          } catch {
            setLruUri(cacheKey, rawPath);
            return rawPath;
          }
        }
        setLruUri(cacheKey, outPath);
        return outPath;
      }

      if (dataOrUri.startsWith('http://') || dataOrUri.startsWith('https://')) {
        return dataOrUri;
      }

      // Direct Base64 string
      const cleanBase64 = dataOrUri.replace(/^data:[^;]+;base64,/, '').trim();
      await ReactNativeBlobUtil.fs.writeFile(outPath, cleanBase64, 'base64');
      setLruUri(cacheKey, outPath);
      return outPath;
    } catch (err) {
      console.warn('[useHelpDeskAttachments] ensureBinaryFile error:', err);
      return outPath;
    }
  }, []);

  const handleOpenDocument = useCallback(async (name: string, dataOrUri: string) => {
    try {
      const cleanName = name || i18nService.t('helpdesk.attachment_file_default');
      const binaryPath = await ensureBinaryFile(dataOrUri, cleanName);
      const isPdf = cleanName.toLowerCase().endsWith('.pdf');

      // Native In-App PDF Rendering: Opens directly inside Sovereign ImagePreviewModal!
      if (Platform.OS === 'android' && isPdf && NativeModules.WhiteDeskNotificationModule?.renderPdfToImage) {
        try {
          const renderedImageUri = await NativeModules.WhiteDeskNotificationModule.renderPdfToImage(binaryPath);
          if (renderedImageUri) {
            setPreviewFileName(cleanName);
            setPreviewImageUri(renderedImageUri);
            return;
          }
        } catch (pdfErr) {
          console.warn('[useHelpDeskAttachments] Native PDF render error, fallback to share:', pdfErr);
        }
      }

      // Fallback for Office docs (docx, xlsx, etc.) or if PDF render fails
      const mime = getFileMimeType(cleanName, 'application/pdf');
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(binaryPath, {
          mimeType: mime,
          dialogTitle: cleanName,
        });
      }
    } catch (err) {
      console.warn('[useHelpDeskAttachments] handleOpenDocument error:', err);
    }
  }, [ensureBinaryFile]);

  const handlePreviewImage = useCallback(async (dataOrUri: string, name?: string) => {
    try {
      if (!dataOrUri) return;
      const effectiveName = name || `image_${Date.now()}.jpg`;
      setPreviewFileName(effectiveName);

      if (dataOrUri.startsWith('http://') || dataOrUri.startsWith('https://')) {
        setPreviewImageUri(dataOrUri);
        return;
      }

      const binaryPath = await ensureBinaryFile(dataOrUri, effectiveName);
      const isPdf = effectiveName.toLowerCase().endsWith('.pdf');

      if (Platform.OS === 'android' && isPdf && NativeModules.WhiteDeskNotificationModule?.renderPdfToImage) {
        try {
          const renderedImageUri = await NativeModules.WhiteDeskNotificationModule.renderPdfToImage(binaryPath);
          if (renderedImageUri) {
            setPreviewImageUri(renderedImageUri);
            return;
          }
        } catch (pdfErr) {
          console.warn('[useHelpDeskAttachments] handlePreviewImage PDF render error:', pdfErr);
        }
      }

      setPreviewImageUri(`file://${binaryPath}`);
    } catch (err) {
      console.warn('[useHelpDeskAttachments] handlePreviewImage error:', err);
      setPreviewImageUri(dataOrUri);
    }
  }, [ensureBinaryFile]);

  return {
    attachedFiles,
    setAttachedFiles,
    attachedFile,
    setAttachedFile,
    handleRemoveAttachedFile,
    clearAttachments,
    attachMenuVisible,
    setAttachMenuVisible,
    formatAttachmentForSend,
    handlePickCamera,
    handlePickGallery,
    handlePickDocument,
    previewImageUri,
    setPreviewImageUri,
    previewFileName,
    setPreviewFileName,
    handleOpenDocument,
    handlePreviewImage,
  };
}
