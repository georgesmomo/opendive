/// <reference types="vite/client" />

/** The repository's `VERSION` file, injected by vite.config.ts (first paint and browser fallback only). */
declare const __OPENDIVE_VERSION__: string;
/** `dev` or `stable` (or `OPENDIVE_CHANNEL`), injected by vite.config.ts. */
declare const __OPENDIVE_CHANNEL__: string;
