type DownloadWriter = { write(bytes: Uint8Array): Promise<number>; close(): Promise<void> };

export async function writeDownload(blob: Blob, file: DownloadWriter, onProgress?: (percent: number) => void) {
  const chunkSize = 4 * 1024 * 1024;
  try {
    for (let offset = 0; offset < blob.size; offset += chunkSize) {
      const bytes = new Uint8Array(await blob.slice(offset, offset + chunkSize).arrayBuffer());
      let written = 0;
      while (written < bytes.length) {
        const count = await file.write(bytes.subarray(written));
        if (!Number.isSafeInteger(count) || count <= 0 || count > bytes.length - written) throw new Error('Could not finish writing the download. Check available disk space.');
        written += count;
      }
      onProgress?.(Math.round(Math.min(blob.size, offset + bytes.length) / blob.size * 100));
    }
  } finally { await file.close(); }
}

export async function saveDesktopDownload(url: string, name: string, onProgress?: (percent: number) => void): Promise<boolean> {
  if (!url.startsWith('blob:')) throw new Error('Invalid local download.');
  const [{ save }, { create }] = await Promise.all([import('@tauri-apps/plugin-dialog'), import('@tauri-apps/plugin-fs')]);
  const cleanName = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 180).replace(/[. ]+$/, '') || 'Umbra download';
  const safeName = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(cleanName) ? `_${cleanName}` : cleanName;
  const path = await save({ title: 'Save Umbra attachment', defaultPath: safeName });
  if (!path) return false;
  const response = await fetch(url);
  if (!response.ok) throw new Error('The prepared download is no longer available. Retry it.');
  const blob = await response.blob();
  const file = await create(path);
  await writeDownload(blob, file, onProgress);
  return true;
}
