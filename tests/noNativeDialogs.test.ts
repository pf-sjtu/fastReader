import { globSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import ts from 'typescript'

// 同名参数和局部函数（例如导入流程的 confirm）不是浏览器 API。
function nativeCalls(files: string[]) {
  const program = ts.createProgram(files, { noLib: true, noResolve: true, types: [], allowJs: true, jsx: ts.JsxEmit.Preserve })
  const checker = program.getTypeChecker()
  const errors: string[] = []
  const native = /^(alert|confirm|prompt)$/
  for (const source of program.getSourceFiles()) {
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node)) {
        let callee = node.expression
        while (ts.isParenthesizedExpression(callee)) callee = callee.expression as ts.LeftHandSideExpression
        let name = ''
        if (ts.isIdentifier(callee) && !checker.getSymbolAtLocation(callee)) name = callee.text
        if ((ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee))
          && ['window', 'globalThis', 'self'].includes(callee.expression.getText(source))) {
          if (ts.isPropertyAccessExpression(callee)) name = callee.name.text
          else if (ts.isStringLiteralLike(callee.argumentExpression)) name = callee.argumentExpression.text
        }
        if (native.test(name)) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
          errors.push(`${source.fileName}:${line + 1} ${name}`)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return errors
}

it('src 禁止浏览器原生弹窗', () => {
  const files = globSync('src/**/*.{ts,tsx,js,jsx,mts,mjs}').filter(file =>
    /\b(alert|confirm|prompt)\b/.test(readFileSync(file, 'utf8')))
  const errors = nativeCalls(files)
  expect(errors, errors.join('\n')).toEqual([])
})
