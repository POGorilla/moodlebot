import { app } from 'electron';

/** "owner/name", filled in by the release build. Empty in local builds, which then never look for updates. */
declare const __REPOSITORY__: string;

const isNewer = (candidate: string, current: string) => candidate.localeCompare(current, 'en', { numeric: true }) > 0;

export async function findUpdate(): Promise<{ version: string; url: string } | null> {
  if (!__REPOSITORY__) return null;
  let response: Response;
  try {
    response = await fetch(`https://api.github.com/repos/${__REPOSITORY__}/releases/latest`, { signal: AbortSignal.timeout(15_000) });
  } catch {
    // Offline is normal here; the next daily check tries again.
    return null;
  }
  if (!response.ok) return null;
  const release = (await response.json()) as { tag_name: string };
  const version = release.tag_name.replace(/^v/, '');
  return isNewer(version, app.getVersion()) ? { version, url: `https://github.com/${__REPOSITORY__}/releases/latest` } : null;
}
