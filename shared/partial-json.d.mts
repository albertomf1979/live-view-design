// Types for shared/partial-json.mjs, so the mod (TypeScript) can read streamed tool arguments like the server does.
export interface ArgsReader {
  push(json: string): void
  readonly fields: Record<string, string | boolean>
  readonly done: ReadonlySet<string>
}
export declare function createArgsReader(): ArgsReader
