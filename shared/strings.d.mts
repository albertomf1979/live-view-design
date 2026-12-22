// Types for shared/strings.mjs.
export declare const STRINGS: { readonly es: Readonly<Record<string, string>>; readonly en: Readonly<Record<string, string>> }
export declare function t(lang: string, key: string, vars?: Readonly<Record<string, string | number>>): string
export type SessionSnapshot = {
  state: string
  startedAt?: number
  endedAt?: number
  endReason?: string
  lastFile?: { path: string; at: number }
  lastCut?: { at: number; reason?: string }
}
export declare function sessionLine(lang: string, s: SessionSnapshot, clock: (ms: number) => string): string
export declare function formatSize(lang: string, bytes: number): string
export declare function checkpointName(lang: string, checkpoint: { readonly reason: string }, time: string): string
export declare function checkpointTime(lang: string, ms: number, now?: number): string
export declare function checkpointDay(lang: string, ms: number, now?: number): string | null
export declare function formatClock(ms: number): string
