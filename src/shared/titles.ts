// Title cleanup shared by the Bun main process and the renderer. Forum titles
// carry prefixes like "[Info] ", "⚠ " and trailing counters, and a download is
// named after the file the agent found; both need the same "what game is this"
// answer, so the rule lives in one place.

/** Strips forum furniture and file-ish suffixes from a title. */
export function cleanTitle(raw: string): string {
  return raw
    .replace(/^\s*(?:\[[^\]]{1,20}\]\s*)+/, '')
    .replace(/^\s*[⚠★●•]+\s*/u, '')
    .replace(/\s*[-–|]\s*(?:Discussion|Cracks?|Downloads?)\b.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Best guess at the game's name for a finished download: the queued title if it
 * has one, else the file name, with an archive extension and scene-style release
 * tags removed.
 */
export function gameTitleFromDownload(item: { title?: string | null; filename?: string | null; path?: string | null }): string {
  const source = item.title?.trim() || item.path?.split(/[\\/]/).pop() || item.filename || '';
  const withoutExtension = source.replace(/\.(zip|rar|7z|iso|tar|gz|xz|exe|bin)$/i, '');
  const withoutTags = withoutExtension
    .replace(/[_.]+/g, ' ')
    .replace(/\b(?:REPACK|CODEX|PLAZA|SKIDROW|EMPRESS|RUNE|TENOKE|ELAMIGOS|GOG|MULTI\d*|RUS|ENG)\b/gi, ' ')
    .replace(/\s{2,}/g, ' ');
  return cleanTitle(withoutTags) || source;
}
