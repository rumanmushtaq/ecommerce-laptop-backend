import type { AttributeType } from '@prisma/client'

export interface AttributeRule {
  type: AttributeType
  options: string[]
  unit: string | null
}

export type ParsedValue = { ok: true; value: string; numberValue: number | null } | { ok: false; message: string }

/** "1TB" → 1024, "512 GB" → 512 (sizes in GB, as the seed stores them). */
function sizeInGB(value: string): number | null {
  const m = value.replace(/,/g, '').match(/([\d.]+)\s*(TB|GB)/i)
  if (!m) return null
  const n = parseFloat(m[1])
  if (!Number.isFinite(n)) return null
  return m[2].toUpperCase() === 'TB' ? n * 1024 : n
}

function leadingNumber(value: string): number | null {
  const m = value.replace(/,/g, '').match(/\d+(\.\d+)?/)
  return m ? parseFloat(m[0]) : null
}

/** Sortable number for a text/select value: only for attributes with a unit (same rule as the seed). */
function numberForUnit(unit: string | null, value: string): number | null {
  if (!unit) return null
  return unit.toUpperCase() === 'GB' ? sizeInGB(value) : leadingNumber(value)
}

/**
 * Checks one product attribute value against its attribute and normalises it:
 * SELECT → must be one of the options (any case; stored in the option's spelling),
 * NUMBER → must be a plain number ("15.6", "1,200"), BOOLEAN → yes/no/true/false (stored "true"/"false"),
 * TEXT → anything. `numberValue` is what range filters and sorting use.
 */
export function parseAttributeValue(rule: AttributeRule, raw: string): ParsedValue {
  const value = raw.trim()
  switch (rule.type) {
    case 'SELECT': {
      const option = rule.options.find((o) => o.toLowerCase() === value.toLowerCase())
      if (!option) {
        const list = rule.options.slice(0, 8).join(', ') + (rule.options.length > 8 ? ', …' : '')
        return { ok: false, message: `Choose one of: ${list}` }
      }
      return { ok: true, value: option, numberValue: numberForUnit(rule.unit, option) }
    }
    case 'NUMBER': {
      const plain = value.replace(/,/g, '')
      if (!/^-?\d+(\.\d+)?$/.test(plain)) return { ok: false, message: 'Enter a number' }
      const n = Number(plain)
      if (!Number.isFinite(n)) return { ok: false, message: 'Enter a number' }
      return { ok: true, value, numberValue: n }
    }
    case 'BOOLEAN': {
      const v = value.toLowerCase()
      if (['true', 'yes', '1'].includes(v)) return { ok: true, value: 'true', numberValue: null }
      if (['false', 'no', '0'].includes(v)) return { ok: true, value: 'false', numberValue: null }
      return { ok: false, message: 'Enter yes or no' }
    }
    default:
      return { ok: true, value, numberValue: numberForUnit(rule.unit, value) }
  }
}
