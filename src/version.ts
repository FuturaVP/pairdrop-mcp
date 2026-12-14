export const TESTED_VERSION = "1.11.3";

export function compareVersion(served: string | undefined): string | undefined {
  if (!served) return `Could not read the PairDrop version; compatibility with ${TESTED_VERSION} is unknown.`;
  const majorMinor = (v: string) => v.split(".").slice(0, 2).join(".");
  if (majorMinor(served) === majorMinor(TESTED_VERSION)) return undefined;
  return `PairDrop serves version ${served}, but pairdrop-mcp was tested with ${TESTED_VERSION}. Transfers may fail.`;
}

export async function checkVersion(url: string): Promise<string | undefined> {
  try {
    const response = await fetch(new URL("service-worker.js", url), { signal: AbortSignal.timeout(10_000) });
    const match = response.ok && /cacheVersion\s*=\s*['"]v?(\d+\.\d+\.\d+)/.exec(await response.text());
    return compareVersion(match ? match[1] : undefined);
  } catch {
    return compareVersion(undefined);
  }
}
