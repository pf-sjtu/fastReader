/** 单测只模拟 DoH，不把它计为业务上游调用。 */
export function offlineProxyDns(
  input: RequestInfo | URL,
  answers: (hostname: string, type: string) => readonly string[] = (_host, type) =>
    type === 'A' ? ['93.184.216.34'] : [],
): Promise<Response> | undefined {
  const target = new URL(input instanceof Request ? input.url : String(input))
  if (target.origin !== 'https://cloudflare-dns.com' || target.pathname !== '/dns-query') return undefined
  const name = target.searchParams.get('name') ?? ''
  const type = target.searchParams.get('type') ?? ''
  return Promise.resolve(Response.json({
    Status: 0,
    Answer: answers(name, type).map((data) => ({ type: type === 'A' ? 1 : 28, data })),
  }))
}
