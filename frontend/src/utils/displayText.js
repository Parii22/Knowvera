/**
 * Strips user-facing "Demo" / "DEMO" / "[DEMO DATA]" words and prefixes from
 * workspace names, record IDs, and import labels without mutating backend records.
 */
export function stripDemoLabels(value) {
  if (value == null) return '';
  return String(value)
    .replace(/\[?\s*\bDEMO\s+DATA\b\s*\]?/gi, '')
    .replace(/\bDEMO[-_]/gi, '')
    .replace(/\bDEMO\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^\s*[-–—|:]\s*/, '')
    .trim();
}
