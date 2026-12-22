// Types for shared/rules.mjs, so the mod (TypeScript) can import the same rules the server uses.
export declare const VISUAL_EXTENSIONS: readonly string[]
export declare const CHECKPOINT_EXTENSIONS: readonly string[]
export declare const SKIPPED_DIRS: readonly string[]
export declare const API_PREFIX: '/__lvd'
export declare const TOKEN_HEADER: 'x-lvd-token'
export declare const CONSOLE_HEADER: 'x-lvd-console'
export declare const DOOR_COOKIE: 'lvd-door'
export declare const SHOT_AGENT: 'LiveViewDesign-Shot'
export declare const PROTOCOL: 5
export declare const PORT_FIRST: number
export declare const PORT_SPAN: number
export declare function normalizePath(p: string): string
export declare function isVisualFile(path: string): boolean
export declare function isInside(root: string, path: string): boolean
export declare function projectId(root: string): string
export declare function basePort(id: string): number
export declare function consoleBasePort(id: string): number
export declare function dataHome(env: Readonly<Record<string, string | undefined>>): string
export declare function projectDir(home: string, id: string): string
export declare function pickLang(setting: unknown, systemLocale: unknown): 'es' | 'en'
export declare function localeFromEnv(env: Readonly<Record<string, string | undefined>> | undefined): string | undefined
