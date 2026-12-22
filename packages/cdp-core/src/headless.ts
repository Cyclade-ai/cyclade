/**
 * Lanceur Chromium Headless pur (WebSocket CDP, zéro Electron) — façade mince.
 */
export type { HttpPolicy, HttpPolicyRequest, HttpPolicyStats } from './http-policy';
export {
  detectBrowserBrand,
  findChromiumBinary,
  getCandidateChromiumBinaries,
  parseDevToolsActivePortContent,
  type BrowserBrand,
  type FindChromiumBinaryOptions,
  type HeadlessContextHandle,
  type HeadlessContextOptions,
  type HeadlessLaunchOptions,
  type HeadlessPageHandle,
  type HeadlessPageOptions,
  type PopupTargetInfo,
} from './headless/launcher';
export {
  cleanupAllHeadlessSync,
  cleanupStaleChromeResources,
  inspectStaleChromeResources,
  isChromeExecutableCommand,
  parseWindowsProcessListJson,
  type OrphanChromeProcessInfo,
  type StaleChromeCleanupOptions,
  type StaleChromeCleanupResult,
  type StaleChromeDirInfo,
  type StaleChromeInspection,
} from './headless/profile';
export { HeadlessBrowser } from './headless/target-manager';
