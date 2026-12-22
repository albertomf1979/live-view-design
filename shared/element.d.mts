// Types for shared/element.mjs.
export type PickedElement = {
  url: string
  viewport: number
  selector: string
  tag: string
  text: string
  width: number
  height: number
  x: number
  y: number
  file?: string
}
export declare function cleanElement(raw: unknown, root?: string): PickedElement | null
export declare function elementLines(lang: 'es' | 'en', element: PickedElement): string
export declare function elementMessage(lang: 'es' | 'en', element: PickedElement, comment: string): string
