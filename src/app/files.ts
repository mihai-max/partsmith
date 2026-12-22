/** Offers a file for download under a name that is safe on every system. */
export function saveFile(name: string, data: Uint8Array | string, type: string): void {
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name.normalize('NFC').replace(/[^\p{L}\p{N}._ -]/gu, '-').slice(0, 120) || 'file';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
