import { csvCell, rupees, toCsv } from './csv'

describe('CSV', () => {
  it('leaves plain text and numbers as they are', () => {
    expect(csvCell('Shop rent')).toBe('Shop rent')
    expect(csvCell(1500.5)).toBe('1500.5')
    expect(csvCell(-20)).toBe('-20')
    expect(csvCell(null)).toBe('')
    expect(csvCell(undefined)).toBe('')
  })

  it('quotes commas, quotes and line breaks', () => {
    expect(csvCell('Boxes, tape')).toBe('"Boxes, tape"')
    expect(csvCell('The "big" one')).toBe('"The ""big"" one"')
    expect(csvCell('two\nlines')).toBe('"two\nlines"')
  })

  it('defuses spreadsheet formulas in text', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
    expect(csvCell('+92 300')).toBe("'+92 300")
    expect(csvCell('-minus')).toBe("'-minus")
    expect(csvCell('@sum')).toBe("'@sum")
  })

  it('builds a BOM-prefixed CRLF file', () => {
    expect(toCsv(['A', 'B'], [['x', 1], [null, 'y,z']])).toBe('﻿A,B\r\nx,1\r\n,"y,z"\r\n')
  })

  it('writes paisa as rupees', () => {
    expect(rupees(150_000_00)).toBe(150_000)
    expect(rupees(1_50)).toBe(1.5)
    expect(rupees(1)).toBe(0.01)
    expect(rupees(-500_00)).toBe(-500)
  })
})
