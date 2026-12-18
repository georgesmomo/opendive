/** An error the CLI can explain to the user without a stack trace. */
export class OpenDiveError extends Error {
  /**
   * @param {string} message what went wrong
   * @param {{ exitCode?: number, hint?: string, cause?: unknown }} [options]
   */
  constructor(message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = 'OpenDiveError';
    /** @type {number} */
    this.exitCode = options.exitCode ?? 1;
    /** @type {string | undefined} */
    this.hint = options.hint;
  }
}

/** Exit codes, stable so scripts can rely on them. */
export const EXIT = Object.freeze({
  OK: 0,
  FAILURE: 1,
  UNSUPPORTED: 2,
  NETWORK: 3,
  CHECKSUM: 4,
});
