// 静态服务器：服务 dist，并按 public/_headers 的规则加响应头（含 Cloudflare 的「! Header」移除语法），
// 用来在真实浏览器里复现线上 CSP。用法：node tests/tour/richDemo/serve.mjs <dist 目录> <端口>
import http from 'node:http'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { pagesHeadersFor, parsePagesHeaders } from '../pagesHeaders.mjs'

const dist = resolve(process.argv[2] ?? 'tmp/rich-demo-dist')
const port = Number(process.argv[3] ?? 5198)
const rules = parsePagesHeaders(readFileSync(resolve('public/_headers'), 'utf8'))
// Cloudflare Pages 会把 /x.html 308 到 /x：模拟它，才能测出 _headers 规则是否真的命中
const REDIRECT = (p) => (p.endsWith('.html') && p !== '/index.html' ? p.slice(0, -5) : null)

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2' }
http
  .createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    const to = REDIRECT(path)
    if (to) {
      res.writeHead(308, { location: to })
      return res.end()
    }
    let file = join(dist, path === '/' ? 'index.html' : path)
    if (existsSync(file) && statSync(file).isDirectory() && existsSync(join(file, 'index.html'))) file = join(file, 'index.html')
    else if (!existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html')
    // 调试入口：/__t/<文件>?csp=<原样 CSP>（省略 csp 则不带 CSP 头）——用来二分 CSP 的哪一项在沙箱里起作用
    if (path.startsWith('/__t/')) {
      const f = join(dist, path.slice(5))
      const q = new URL(req.url, 'http://x').searchParams
      const h = { 'content-type': types[extname(f)] ?? 'text/plain' }
      if (q.has('csp')) h['content-security-policy'] = q.get('csp')
      res.writeHead(200, h)
      return res.end(readFileSync(f))
    }
    const headers = pagesHeadersFor(rules, path)
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', ...headers })
    res.end(readFileSync(file))
  })
  .listen(port, () => console.log(`serving ${dist} on http://localhost:${port}`))
