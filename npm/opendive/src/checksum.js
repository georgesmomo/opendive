import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

/**
 * Parses `sha256sum` output (`<hex>  <name>` or `<hex> *<name>`).
 * @param {string} text
 * @returns {Map<string, string>} file name -> lowercase hex digest
 */
export function parseChecksums(text) {
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (m) out.set(m[2].replace(/^\.\//, ''), m[1].toLowerCase());
  }
  return out;
}

/**
 * @param {string} file
 * @returns {Promise<string>} lowercase hex SHA-256
 */
export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}
