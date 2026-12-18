/** `[a-z0-9-]+`, accent-folded, at most 64 chars, never empty. */
export function slugify(name: string): string {
  const slug = String(name)
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/œ/gi, 'oe')
    .replace(/æ/gi, 'ae')
    .replace(/ß/g, 'ss')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return slug || 'skill';
}

/**
 * Comparison form for trigger phrases and utterances: lower-case, accent-free, punctuation turned
 * into single spaces ("Résumé-moi l'écran !" -> "resume moi l ecran").
 */
export function normalizePhrase(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/œ/gi, 'oe')
    .replace(/æ/gi, 'ae')
    .replace(/ß/g, 'ss')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
