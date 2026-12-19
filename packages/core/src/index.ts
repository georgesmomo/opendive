/**
 * @opendive/core — agent brain, provider router, skills and voice logic.
 *
 * Pure TypeScript: must run unchanged in Node (tests, headless e2e) and in
 * the Tauri webview. Never import Node built-ins, Tauri APIs or DOM-only
 * APIs here; everything platform-specific goes through the `Platform`
 * contract (./contracts/platform.ts).
 *
 * Consumed as TypeScript source (no build step): the desktop app imports
 * `@opendive/core` and Vite compiles it.
 */
export * from './contracts';
export * from './settings';
export * from './skills';
export * from './llm';
export * from './agent';
export * from './capture';
export * from './safety';
export * from './voice';
export * from './i18n/languages';

export const CORE_VERSION = '0.5.0';
