import { parseGreCsv } from '@shared/greCsv'

const header = 'word,pos,def_en,def_zh,example,roots,rank\n'

test('parses quoted fields containing commas and quotes', () => {
  const { rows, errors } = parseGreCsv(header + 'abate,v,"to lessen, reduce","减弱","The storm ""finally"" abated.",,5\n')
  expect(errors).toEqual([])
  expect(rows[0]).toEqual({ word: 'abate', pos: 'v', def_en: 'to lessen, reduce', def_zh: '减弱', example: 'The storm "finally" abated.', rank: 5 })
})

test('missing def_en is reported with its line number and skipped', () => {
  const { rows, errors } = parseGreCsv(header + 'ok,n,fine,,,,\nbad,n,,,,,\n')
  expect(rows.map((r) => r.word)).toEqual(['ok'])
  expect(errors).toEqual([{ line: 3, message: 'missing def_en' }])
})

test('duplicate word reported as error', () => {
  const { rows, errors } = parseGreCsv(header + 'a,n,x,,,,\nA,n,y,,,,\n')
  expect(rows).toHaveLength(1)
  expect(errors[0]).toMatchObject({ line: 3, message: 'duplicate word "A"' })
})

test('BOM stripped, CRLF handled, rank defaults to row order', () => {
  const { rows } = parseGreCsv('﻿' + header.replace('\n', '\r\n') + 'a,n,x,甲,,,\r\nb,n,y,,,,\r\n')
  expect(rows.map((r) => [r.word, r.rank, r.def_zh])).toEqual([['a', 1, '甲'], ['b', 2, undefined]])
})

test('header with only required columns is accepted', () => {
  expect(parseGreCsv('word,pos,def_en\nx,n,y\n').rows).toHaveLength(1)
})

test('missing required header column is an error', () => {
  expect(parseGreCsv('word,def_en\nx,y\n').errors).toEqual([{ line: 1, message: 'missing column: pos' }])
})

test('non-integer or out-of-range rank is an error, not a failed import', () => {
  const { rows, errors } = parseGreCsv(header + 'a,n,x,,,,1.5\nb,n,y,,,,100000\nc,n,z,,,,3\n')
  expect(rows.map((r) => r.word)).toEqual(['c'])
  expect(errors.map((e) => e.line)).toEqual([2, 3])
})

test('phonetic column is optional and normalised to /…/', () => {
  const withIpa = parseGreCsv('word,pos,phonetic,def_en\nquerulous,adj,[\'kwɛrələs],complaining\ndeny,v,/dɪˈnaɪ/,refuse\nx,n,,y\n')
  expect(withIpa.errors).toEqual([])
  expect(withIpa.rows.map((r) => r.phonetic)).toEqual(["/'kwɛrələs/", '/dɪˈnaɪ/', undefined])
  expect(parseGreCsv('word,pos,def_en\nx,n,y\n').rows[0].phonetic).toBeUndefined()
})
