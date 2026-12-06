/** 读 Pages 静态响应头规则，保留声明与匹配顺序。 */
export function parsePagesHeaders(text) {
  const rules = []
  let current = null
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue
    if (!/^\s/.test(line)) {
      current = { pattern: line.trim(), set: [], remove: [] }
      rules.push(current)
    } else if (line.trim().startsWith('!')) {
      current.remove.push(line.trim().slice(1).trim().toLowerCase())
    } else {
      const colon = line.indexOf(':')
      current.set.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()])
    }
  }
  return rules
}

export function pagesHeadersFor(rules, path) {
  const headers = {}
  for (const { pattern, set, remove } of rules) {
    const matches = pattern.endsWith('/*') ? path.startsWith(pattern.slice(0, -1)) : pattern === path
    if (!matches) continue
    for (const key of remove) delete headers[key]
    for (const [name, value] of set) {
      const key = name.toLowerCase()
      headers[key] = headers[key] ? `${headers[key]}, ${value}` : value
    }
  }
  return headers
}
