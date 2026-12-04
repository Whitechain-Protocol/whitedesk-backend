import { NativeModules } from 'react-native';
import ReactNativeBlobUtil from 'react-native-blob-util';
import { vaultKeyManager, bytesToBase64, base64ToBytes } from './vaultKeys';

export const PACK_MAX_BYTES = 67_108_864; // 64 MB exact
export const PACK_URI_PREFIX = 'file://__wdpack__/';
export const PACK_SEGMENT_URI_PREFIX = 'file://__wdpackseg__/';
export const COMPACTION_DEAD_RATIO_THRESHOLD = 0.40;

export interface PackSliceRef {
  packId: string;
  byteOffset: number;
  byteLength: number;
  attId?: string;
}

export interface PackSegmentRef {
  id: string;
  attId: string;
  segmentIndex: number;
  packId: string;
  byteOffset: number;
  byteLength: number;
}

export interface PackAppendResult {
  packId: string;
  byteOffset: number;
  byteLength: number;
  uri: string;
  attId: string;
  segments?: PackSegmentRef[];
}

export interface CompactLiveBlock {
  id: string;
  kind?: 'attachment' | 'segment';
  byteOffset: number;
  byteLength: number;
}

export interface CompactRemappedBlock {
  id: string;
  kind?: 'attachment' | 'segment';
  newOffset: number;
  byteLength: number;
}

function getDeskVaultDirPath(): string {
  return `${ReactNativeBlobUtil.fs.dirs.DocumentDir}/vaults/desk`;
}

function parsePackIndex(name: string): number | null {
  if (!name.startsWith('desk_pack_') || !name.endsWith('.bin')) return null;
  const raw = name.slice('desk_pack_'.length, -'.bin'.length);
  const num = Number(raw);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function formatPackName(idx: number): string {
  return idx < 1000 ? `desk_pack_${String(idx).padStart(3, '0')}.bin` : `desk_pack_${idx}.bin`;
}

export function buildPackUri(
  packId: string,
  byteOffset: number,
  byteLength: number,
  attId: string,
  ext: string = 'bin'
): string {
  const cleanExt = (ext || 'bin').replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'bin';
  return `${PACK_URI_PREFIX}${packId}/${byteOffset}/${byteLength}/${attId}.${cleanExt}`;
}

export function buildPackSegUri(attId: string, ext: string = 'bin'): string {
  const cleanExt = (ext || 'bin').replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'bin';
  return `${PACK_SEGMENT_URI_PREFIX}${attId}.${cleanExt}`;
}

export function parsePackSegUri(rawUriOrData: string | null | undefined): { attId: string; ext: string } | null {
  if (!rawUriOrData) return null;
  let clean = rawUriOrData.trim();
  if (clean.startsWith('data:')) {
    const commaIdx = clean.indexOf(',');
    if (commaIdx >= 0) clean = clean.slice(commaIdx + 1).trim();
  }
  if (!clean.startsWith(PACK_SEGMENT_URI_PREFIX)) return null;
  const tail = clean.slice(PACK_SEGMENT_URI_PREFIX.length).trim();
  if (!tail) return null;
  const dotIdx = tail.lastIndexOf('.');
  if (dotIdx > 0) {
    return { attId: tail.slice(0, dotIdx), ext: tail.slice(dotIdx + 1) || 'bin' };
  }
  return { attId: tail, ext: 'bin' };
}

export function parsePackUri(rawUriOrData: string | null | undefined): PackSliceRef | null {
  if (!rawUriOrData) return null;
  let clean = rawUriOrData.trim();
  if (clean.startsWith('data:')) {
    const commaIdx = clean.indexOf(',');
    if (commaIdx >= 0) clean = clean.slice(commaIdx + 1).trim();
  }
  let body = '';
  if (clean.startsWith(PACK_URI_PREFIX)) {
    body = clean.slice(PACK_URI_PREFIX.length);
  } else if (clean.startsWith('wdpack://')) {
    body = clean.slice('wdpack://'.length);
  } else {
    return null;
  }

  const parts = body.split('/');
  if (parts.length < 3) return null;
  const packId = parts[0];
  const byteOffset = Number(parts[1]);
  const byteLength = Number(parts[2]);
  if (!packId || !Number.isFinite(byteOffset) || !Number.isFinite(byteLength) || byteOffset < 0 || byteLength <= 0) {
    return null;
  }
  const tail = parts[3] || '';
  const attId = tail ? tail.split('.')[0] : undefined;
  return { packId, byteOffset, byteLength, attId };
}

let _jsAppendChain: Promise<any> = Promise.resolve();

async function appendViaJsFallback(cipherBase64: string, cipherByteLen: number): Promise<{
  packId: string;
  byteOffset: number;
  byteLength: number;
}> {
  const run = _jsAppendChain.then(async () => {
    const deskDir = getDeskVaultDirPath();
    if (!(await ReactNativeBlobUtil.fs.isDir(deskDir))) {
      await ReactNativeBlobUtil.fs.mkdir(deskDir);
    }
    const files = await ReactNativeBlobUtil.fs.ls(deskDir);
    const indices = files
      .map(parsePackIndex)
      .filter((n): n is number => n !== null)
      .sort((a, b) => a - b);

    let activeIdx = indices.length > 0 ? indices[indices.length - 1] : 1;
    let packId = formatPackName(activeIdx);
    let packPath = `${deskDir}/${packId}`;

    let currentSize = 0;
    if (await ReactNativeBlobUtil.fs.exists(packPath)) {
      const stat = await ReactNativeBlobUtil.fs.stat(packPath);
      currentSize = Number(stat.size || 0);
      if (currentSize > 0 && currentSize + cipherByteLen > PACK_MAX_BYTES) {
        activeIdx += 1;
        packId = formatPackName(activeIdx);
        packPath = `${deskDir}/${packId}`;
        currentSize = 0;
      }
    }

    if (currentSize === 0 && !(await ReactNativeBlobUtil.fs.exists(packPath))) {
      await ReactNativeBlobUtil.fs.writeFile(packPath, cipherBase64, 'base64');
    } else {
      await ReactNativeBlobUtil.fs.appendFile(packPath, cipherBase64, 'base64');
    }

    return {
      packId,
      byteOffset: currentSize,
      byteLength: cipherByteLen,
    };
  });
  _jsAppendChain = run.catch(() => {});
  return run;
}

async function readSliceViaJsFallback(packId: string, byteOffset: number, byteLength: number): Promise<string> {
  const packPath = `${getDeskVaultDirPath()}/${packId}`;
  // Stream in 256 KB chunks via ReactNativeBlobUtil.fs.readStream to slice exact byte window
  return new Promise<string>((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let cursor = 0;
    const endOffset = byteOffset + byteLength;

    ReactNativeBlobUtil.fs
      .readStream(packPath, 'base64', 262144)
      .then((ifstream) => {
        ifstream.open();
        ifstream.onData((b64Chunk: string | number[]) => {
          if (cursor >= endOffset) return;
          const bytes = typeof b64Chunk === 'string' ? base64ToBytes(b64Chunk) : new Uint8Array(b64Chunk);
          const chunkStart = cursor;
          const chunkEnd = cursor + bytes.length;
          cursor = chunkEnd;

          if (chunkEnd <= byteOffset || chunkStart >= endOffset) {
            return;
          }
          const sliceStart = Math.max(0, byteOffset - chunkStart);
          const sliceEnd = Math.min(bytes.length, endOffset - chunkStart);
          chunks.push(bytes.subarray(sliceStart, sliceEnd));
        });
        ifstream.onError((err) => reject(err));
        ifstream.onEnd(() => {
          const out = new Uint8Array(byteLength);
          let pos = 0;
          for (const c of chunks) {
            const len = Math.min(c.length, byteLength - pos);
            if (len > 0) {
              out.set(c.subarray(0, len), pos);
              pos += len;
            }
          }
          resolve(bytesToBase64(pos === out.length ? out : out.subarray(0, pos)));
        });
      })
      .catch(reject);
  });
}

export const packfileStore = {
  /**
   * Encrypts raw binary attachment (> 512 B) with HKDF "whitedesk-desk" AES-256-GCM key
   * and appends to active 64 MB desk_pack_XXX.bin container.
   * Automatically splits payloads exceeding PACK_MAX_BYTES into ordered attachment_segments.
   */
  async appendEncryptedAttachment(
    rawBytes: Uint8Array,
    fileName?: string | null,
    explicitAttId?: string,
    maxSegmentBytes: number = PACK_MAX_BYTES
  ): Promise<PackAppendResult> {
    await vaultKeyManager.ensureInitialized();
    const attId =
      explicitAttId ||
      `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    const ext = (fileName || '').split('.').pop()?.toLowerCase() || 'bin';

    const effectiveLimit = Math.max(1024, Math.min(maxSegmentBytes, PACK_MAX_BYTES));
    // If raw payload (+ 28-byte AES-GCM IV+tag overhead) exceeds pack boundary, split into encrypted segments
    if (rawBytes.length + 28 > effectiveLimit) {
      return this.appendEncryptedSegments(rawBytes, fileName, attId, effectiveLimit - 28);
    }

    const cipherBytes = vaultKeyManager.encryptDeskBytesSync(rawBytes);
    const cipherBase64 = bytesToBase64(cipherBytes);

    let res: { packId: string; byteOffset: number; byteLength: number };
    const nativeMod = NativeModules.VaultPackModule;
    if (nativeMod?.appendToPack) {
      res = await nativeMod.appendToPack(cipherBase64);
    } else {
      res = await appendViaJsFallback(cipherBase64, cipherBytes.length);
    }

    const uri = buildPackUri(res.packId, res.byteOffset, res.byteLength, attId, ext);

    return {
      packId: res.packId,
      byteOffset: Number(res.byteOffset),
      byteLength: Number(res.byteLength),
      uri,
      attId,
    };
  },

  /**
   * Splits a large payload (> 64 MB or explicit chunk size, e.g. 24 MB R2 parts) into independently
   * AES-256-GCM encrypted segments appended sequentially across desk_pack_XXX.bin containers.
   */
  async appendEncryptedSegments(
    rawBytes: Uint8Array,
    fileName?: string | null,
    explicitAttId?: string,
    plainChunkBytes: number = 24 * 1024 * 1024
  ): Promise<PackAppendResult> {
    await vaultKeyManager.ensureInitialized();
    const attId =
      explicitAttId ||
      `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    const ext = (fileName || '').split('.').pop()?.toLowerCase() || 'bin';
    const chunkSize = Math.max(1024, Math.min(plainChunkBytes, PACK_MAX_BYTES - 64));
    const nativeMod = NativeModules.VaultPackModule;

    const segments: PackSegmentRef[] = [];
    let segIndex = 0;
    for (let cursor = 0; cursor < rawBytes.length; cursor += chunkSize) {
      const slice = rawBytes.subarray(cursor, Math.min(cursor + chunkSize, rawBytes.length));
      const cipherBytes = vaultKeyManager.encryptDeskBytesSync(slice);
      const cipherBase64 = bytesToBase64(cipherBytes);
      const written: { packId: string; byteOffset: number; byteLength: number } =
        nativeMod?.appendToPack
          ? await nativeMod.appendToPack(cipherBase64)
          : await appendViaJsFallback(cipherBase64, cipherBytes.length);

      segments.push({
        id: `${attId}_seg_${segIndex}`,
        attId,
        segmentIndex: segIndex,
        packId: written.packId,
        byteOffset: Number(written.byteOffset),
        byteLength: Number(written.byteLength),
      });
      segIndex++;
    }

    const first = segments[0] || { packId: 'desk_pack_001.bin', byteOffset: 0, byteLength: 0 };
    const totalCipherBytes = segments.reduce((acc, s) => acc + s.byteLength, 0);
    return {
      packId: first.packId,
      byteOffset: first.byteOffset,
      byteLength: totalCipherBytes,
      uri: buildPackSegUri(attId, ext),
      attId,
      segments,
    };
  },

  /**
   * Streams decrypted segments in segment_index order to avoid peak RAM spikes on > 64 MB files.
   */
  async streamDecryptedSegments(
    segments: Array<{ segmentIndex: number; packId: string; byteOffset: number; byteLength: number }>,
    onChunk: (plainChunk: Uint8Array, segmentIndex: number) => Promise<void> | void
  ): Promise<void> {
    await vaultKeyManager.ensureInitialized();
    const ordered = [...segments].sort((a, b) => a.segmentIndex - b.segmentIndex);
    for (const seg of ordered) {
      const plain = await this.readDecryptedBytes(seg.packId, seg.byteOffset, seg.byteLength);
      await onChunk(plain, seg.segmentIndex);
    }
  },

  /**
   * Reads and concatenates all decrypted segments in segment_index order.
   */
  async readDecryptedSegments(
    segments: Array<{ segmentIndex: number; packId: string; byteOffset: number; byteLength: number }>
  ): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    let totalLen = 0;
    await this.streamDecryptedSegments(segments, (chunk) => {
      chunks.push(chunk);
      totalLen += chunk.length;
    });
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    return merged;
  },

  /**
   * Seeks (pread) exact [byteOffset, byteLength] slice from desk_pack_XXX.bin and decrypts AES-256-GCM.
   */
  async readDecryptedBytes(packId: string, byteOffset: number, byteLength: number): Promise<Uint8Array> {
    await vaultKeyManager.ensureInitialized();
    const nativeMod = NativeModules.VaultPackModule;
    let cipherB64: string;
    if (nativeMod?.readPackSlice) {
      cipherB64 = await nativeMod.readPackSlice(packId, byteOffset, byteLength);
    } else {
      cipherB64 = await readSliceViaJsFallback(packId, byteOffset, byteLength);
    }
    const cipherBytes = base64ToBytes(cipherB64);
    return vaultKeyManager.decryptDeskBytesSync(cipherBytes);
  },

  /**
   * Generates a 240px (~8-12 KB WebP/JPEG) micro-preview thumbnail blob via Native BitmapFactory / ImageIO.
   */
  async generateThumb240Blob(base64OrPath: string): Promise<Uint8Array | null> {
    try {
      const nativeMod = NativeModules.VaultPackModule;
      if (!nativeMod?.generateThumb240) return null;
      const thumbB64: string | null = await nativeMod.generateThumb240(base64OrPath);
      if (!thumbB64) return null;
      const bytes = base64ToBytes(thumbB64);
      return bytes.length > 0 ? bytes : null;
    } catch {
      return null;
    }
  },

  /**
   * Compacts a packfile natively when deleted block ratio exceeds 40%, returning remapped offsets
   * for both single-block attachments and multi-segment attachment_segments.
   */
  async compactSinglePack(
    packId: string,
    liveBlocks: CompactLiveBlock[]
  ): Promise<CompactRemappedBlock[] | null> {
    const nativeMod = NativeModules.VaultPackModule;
    if (!nativeMod?.compactPack) return null;
    try {
      const rawJson: string = await nativeMod.compactPack(packId, JSON.stringify(liveBlocks));
      const parsed = JSON.parse(rawJson || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      console.warn(`[packfileStore] compactSinglePack failed for ${packId}:`, e);
      return null;
    }
  },
};
