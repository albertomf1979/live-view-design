// Types for shared/live-doc.mjs, so the mod (TypeScript) uses the same file kinds and limits as the server.
export declare const LIVE_LIMIT: number
export type LiveKind = 'html' | 'css' | 'code'
export type LiveFrame =
  | { type: 'html'; html: string; phase: 'styles' | 'content'; size: number; rules: number }
  | { type: 'css'; css: string; size: number }
  | { type: 'code'; size: number }
export declare function liveKind(path: string): LiveKind | null
export declare function utf8Length(s: string): number
export declare function closeOpenTags(fragment: string): string
export declare function trimOpenStyle(html: string): string
export declare function completeCss(css: string): string
export declare function countRules(css: string): number
export declare function applyEdit(base: string, old: string, text: string, replaceAll: boolean): string | null
export declare function buildLive(call: { kind: 'write' | 'edit'; path: string; text: string; base?: string; old?: string; replaceAll?: boolean }): LiveFrame | null
