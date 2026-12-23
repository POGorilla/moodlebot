const UPLOAD_URL = 'https://litterbox.catbox.moe/resources/internals/api.php';
export const PUBLIC_HOST = 'https://litter.catbox.moe/';

/** Returns null when the host does not take the file, so the caller can save it on the PC instead. */
export async function uploadToPublicHost(name: string, bytes: Uint8Array): Promise<string | null> {
  const form = new FormData();
  form.append('reqtype', 'fileupload');
  form.append('time', '72h');
  form.append('fileToUpload', new Blob([Uint8Array.from(bytes)]), name);
  try {
    const response = await fetch(UPLOAD_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) });
    const link = (await response.text()).trim();
    return response.ok && link.startsWith(PUBLIC_HOST) ? link : null;
  } catch {
    return null;
  }
}
