// Types of a recorded stream fixture (see the .mjs beside it).
declare const fixture: {
  source: string
  tool: 'Write' | 'Edit'
  agentId: string | null
  input: Record<string, string>
  chunks: [ms: number, json: string][]
}
export default fixture
