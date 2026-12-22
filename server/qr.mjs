// The QR code of the phone's link, drawn here so that there is nothing to install and nobody else sees the link.
// ISO/IEC 18004: byte mode, error correction M, versions 1 to 6. The link needs version 4 at most.

/** For each version: codewords of correction in each block, blocks, and codewords of data in each block. */
const VERSIONS = [[10, 1, 16], [16, 1, 28], [26, 1, 44], [18, 2, 32], [24, 2, 43], [16, 4, 27]]
const MASKS = [
  (y, x) => (y + x) % 2, y => y % 2, (y, x) => x % 3, (y, x) => (y + x) % 3,
  (y, x) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2, (y, x) => ((y * x) % 2) + ((y * x) % 3),
  (y, x) => (((y * x) % 2) + ((y * x) % 3)) % 2, (y, x) => (((y + x) % 2) + ((y * x) % 3)) % 2,
]

// Arithmetic of GF(256), with the polynomial of the standard.
const EXP = []
const LOG = []
for (let i = 0, n = 1; i < 255; i++) {
  EXP[i] = n
  LOG[n] = i
  n = n << 1 ^ (n & 128 ? 0x11d : 0)
}
const times = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0)

/** Reed-Solomon: the `count` codewords that let a reader mend the block. */
export function errorCodes(data, count) {
  let generator = [1]
  for (let i = 0; i < count; i++) generator = [...generator, 0].map((n, j) => n ^ (j ? times(generator[j - 1], EXP[i]) : 0))
  const rest = [...data, ...Array(count).fill(0)]
  for (let i = 0; i < data.length; i++) {
    const lead = rest[i]
    for (let j = 0; j <= count; j++) rest[i + j] ^= times(generator[j], lead)
  }
  return rest.slice(data.length)
}

/** The text as codewords: mode, length, bytes and padding, cut in blocks that are laid one codeword of each at a time. */
function codewords(bytes, [ecc, blocks, size]) {
  const total = blocks * size
  const bits = [4, 4, bytes.length, 8, ...[...bytes].flatMap(b => [b, 8])]
  let text = ''
  for (let i = 0; i < bits.length; i += 2) text += bits[i].toString(2).padStart(bits[i + 1], '0')
  text += '0'.repeat(Math.min(4, total * 8 - text.length))
  const data = text.match(/.{1,8}/g).map(b => parseInt(b.padEnd(8, '0'), 2))
  for (let i = 0; data.length < total; i++) data.push(i % 2 ? 17 : 236)
  const cut = Array.from({ length: blocks }, (_, i) => data.slice(i * size, (i + 1) * size))
  const codes = cut.map(block => errorCodes(block, ecc))
  const laid = (lists, length) => Array.from({ length }, (_, i) => lists.map(list => list[i])).flat()
  return [...laid(cut, size), ...laid(codes, ecc)]
}

/** What a reader finds the code by; `null` where the data goes. */
function skeleton(version) {
  const size = 17 + 4 * version
  const m = Array.from({ length: size }, () => Array(size).fill(null))
  const square = (cy, cx, reach, dark) => {
    for (let y = -reach; y <= reach; y++) for (let x = -reach; x <= reach; x++) if (m[cy + y]?.[cx + x] !== undefined) m[cy + y][cx + x] = dark(Math.max(Math.abs(y), Math.abs(x)))
  }
  for (let i = 8; i < size - 8; i++) m[6][i] = m[i][6] = i % 2 === 0
  for (const [y, x] of [[3, 3], [3, size - 4], [size - 4, 3]]) square(y, x, 4, d => d !== 2 && d !== 4)
  if (version > 1) square(size - 7, size - 7, 2, d => d !== 1)
  for (const [y, x] of formatPlaces(size).flat()) m[y][x] = false // kept for the format
  m[size - 8][8] = true
  return m
}

/** Where the fifteen bits of the format go, twice; the most significant one first. */
function formatPlaces(size) {
  const corner = [0, 1, 2, 3, 4, 5, 7, 8].map(x => [8, x]).concat([7, 5, 4, 3, 2, 1, 0].map(y => [y, 8]))
  const sides = [1, 2, 3, 4, 5, 6, 7].map(n => [size - n, 8]).concat([8, 7, 6, 5, 4, 3, 2, 1].map(n => [8, size - n]))
  return [corner, sides]
}

function formatBits(mask) {
  let rest = mask << 10 // level M is 00
  for (let i = 14; i >= 10; i--) if (rest >> i & 1) rest ^= 0x537 << i - 10
  return (mask << 10 | rest) ^ 0x5412
}

/** Lays the codewords in columns of two, from the right, up and down in turn. */
function* places(m) {
  const size = m.length
  let up = true
  for (let right = size - 1; right > 0; right -= 2, up = !up) {
    if (right === 6) right = 5 // the timing line
    for (let i = 0; i < size; i++) for (const x of [right, right - 1]) {
      const y = up ? size - 1 - i : i
      if (m[y][x] === null) yield [y, x]
    }
  }
}

/** How hard it is to read: long runs, blocks, what looks like a finder pattern, and too much of one colour. */
function penalty(m) {
  const size = m.length
  const lines = [...m, ...m.map((_, x) => m.map(row => row[x]))].map(line => line.map(Number).join(''))
  let score = 0
  for (const line of lines) {
    for (const [run] of line.matchAll(/0{5,}|1{5,}/g)) score += run.length - 2
    score += 40 * (line.match(/(?=10111010000|00001011101)/g)?.length ?? 0)
  }
  for (let y = 1; y < size; y++) for (let x = 1; x < size; x++) if (m[y][x] === m[y - 1][x] && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x - 1]) score += 3
  const dark = m.flat().filter(Boolean).length / size ** 2
  return score + 10 * Math.floor(Math.abs(dark - 0.5) * 20)
}

/** The code: true is a dark module. */
export function qrMatrix(text) {
  const bytes = Buffer.from(text, 'utf8')
  const version = 1 + VERSIONS.findIndex(([, blocks, size]) => bytes.length <= blocks * size - 2)
  if (!version) throw new RangeError(`too long for a code: ${bytes.length} bytes`)
  const base = skeleton(version)
  const bits = codewords(bytes, VERSIONS[version - 1]).flatMap(n => [7, 6, 5, 4, 3, 2, 1, 0].map(i => n >> i & 1))
  const spots = [...places(base)]
  const drawn = MASKS.map((mask, i) => {
    const m = base.map(row => [...row])
    spots.forEach(([y, x], n) => { m[y][x] = Boolean((bits[n] ?? 0) ^ (mask(y, x) === 0)) })
    const format = formatBits(i)
    for (const copy of formatPlaces(m.length)) copy.forEach(([y, x], n) => { m[y][x] = Boolean(format >> 14 - n & 1) })
    m[m.length - 8][8] = true
    return { m, score: penalty(m) }
  })
  return drawn.reduce((best, one) => (one.score < best.score ? one : best)).m
}

export function qrSvg(matrix) {
  const size = matrix.length + 8
  const path = matrix.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x + 4} ${y + 4}h1v1h-1z` : ''))).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`
}

/** For a terminal, to be written in black on white: each character is two modules, one above the other. */
export function qrText(matrix) {
  const wide = matrix.length + 4
  const at = (y, x) => matrix[y - 2]?.[x - 2] ?? false
  return Array.from({ length: Math.ceil(wide / 2) }, (_, line) =>
    Array.from({ length: wide }, (_, x) => ' ▀▄█'[Number(at(line * 2, x)) + 2 * Number(at(line * 2 + 1, x))]).join(''))
}
