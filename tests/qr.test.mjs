// The QR code of the phone's link. That it can be read was checked with macOS's own reader: the matrix it read back
// is the one kept in fixtures/qr.txt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { errorCodes, qrMatrix, qrSvg, qrText } from '../server/qr.mjs'

const LINK = 'http://192.168.1.33:48703/m/AAAAAAAAAAAAAAAAAAAAAA'
const draw = matrix => matrix.map(row => row.map(dark => (dark ? '#' : '.')).join(''))

test('the error correction matches a known example', () => {
  const hello = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17] // «HELLO WORLD», version 1-M
  assert.deepEqual(errorCodes(hello, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23])
})

test('it is as small as the text allows, and too long a text is refused', () => {
  assert.equal(qrMatrix(`http://192.168.100.100:48719/m/${'x'.repeat(22)}`).length, 33) // the longest link: version 4
  // What each version holds (ISO/IEC 18004, byte mode, level M): one more goes to the next.
  for (const [i, holds] of [14, 26, 42, 62, 84, 106].entries()) {
    const size = 21 + 4 * i
    const matrix = qrMatrix('x'.repeat(holds))
    assert.deepEqual([matrix.length, matrix.every(row => row.length === size)], [size, true])
    if (i < 5) assert.equal(qrMatrix('x'.repeat(holds + 1)).length, size + 4)
  }
  assert.throws(() => qrMatrix('x'.repeat(107)), RangeError)
  assert.throws(() => qrMatrix('ñ'.repeat(54)), RangeError) // bytes, not letters
})

test('the finder patterns, the timing lines and the dark module are in place', () => {
  const rows = draw(qrMatrix(LINK))
  const finder = ['#######.', '#.....#.', '#.###.#.', '#.###.#.', '#.###.#.', '#.....#.', '#######.', '........']
  assert.deepEqual(rows.slice(0, 8).map(r => r.slice(0, 8)), finder)
  assert.deepEqual(rows.slice(0, 8).map(r => [...r.slice(-8)].reverse().join('')), finder)
  assert.deepEqual(rows.slice(-8).reverse().map(r => r.slice(0, 8)), finder)
  assert.equal(rows[6].slice(8, 25), '#.#.#.#.#.#.#.#.#')
  assert.equal(rows.map(r => r[6]).join('').slice(8, 25), '#.#.#.#.#.#.#.#.#')
  assert.equal(rows[33 - 8][8], '#')
  assert.deepEqual(rows.slice(24, 29).map(r => r.slice(24, 29)), ['#####', '#...#', '#.#.#', '#...#', '#####'])
})

test('a known link gives the matrix that was read back', async () => {
  const kept = (await readFile(new URL('./fixtures/qr.txt', import.meta.url), 'utf8')).trim().split('\n')
  assert.deepEqual(draw(qrMatrix(LINK)), kept)
})

test('the svg is small and has no script', () => {
  const svg = qrSvg(qrMatrix(LINK))
  assert.ok(svg.length < 131_072, `${svg.length}`)
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 41 41"/) // four modules of margin on each side
  assert.equal(svg.match(/<path/g).length, 1)
  assert.match(svg, /fill="#fff"/)
  assert.doesNotMatch(svg, /<script|\son\w+=|href/i)
})

test('the text has two rows in each line, and the same drawing', () => {
  const matrix = qrMatrix(LINK)
  const lines = qrText(matrix)
  assert.deepEqual([lines.length, new Set(lines.map(l => [...l].length))], [19, new Set([37])]) // two modules of margin
  const back = lines.flatMap(l => [[...l].map(c => '▀█'.includes(c)), [...l].map(c => '▄█'.includes(c))])
  assert.deepEqual(draw(back.slice(2, 35).map(row => row.slice(2, 35))), draw(matrix))
  assert.equal(back.filter((_, y) => y < 2 || y > 34).flat().some(Boolean), false)
})
