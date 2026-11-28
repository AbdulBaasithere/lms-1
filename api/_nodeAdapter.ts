import type { IncomingMessage, ServerResponse } from 'node:http'

export type WebRequestHandler = (req: Request) => Promise<Response>
export type NodeIncomingRequest = IncomingMessage & { body?: unknown }

function toStrictUint8Array(buf: Buffer): Uint8Array<ArrayBuffer> {
  const ab = new ArrayBuffer(buf.byteLength)
  const view = new Uint8Array(ab)
  view.set(buf)
  return view
}

async function readNodeRequestBody(
  req: NodeIncomingRequest,
): Promise<{ body?: Uint8Array<ArrayBuffer>; defaultContentType?: string }> {
  const method = (req.method || 'GET').toUpperCase()
  if (method === 'GET' || method === 'HEAD') return {}

  if (req.body !== undefined) {
    if (Buffer.isBuffer(req.body)) {
      return { body: toStrictUint8Array(req.body) }
    }
    if (typeof req.body === 'string') {
      return { body: toStrictUint8Array(Buffer.from(req.body, 'utf8')) }
    }
    return {
      body: toStrictUint8Array(Buffer.from(JSON.stringify(req.body), 'utf8')),
      defaultContentType: 'application/json',
    }
  }

  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  if (chunks.length === 0) return {}
  return { body: toStrictUint8Array(Buffer.concat(chunks)) }
}

function buildRequestUrl(req: IncomingMessage): string {
  const protoRaw = req.headers['x-forwarded-proto']
  const proto = (Array.isArray(protoRaw) ? protoRaw[0] : protoRaw)?.split(',')[0]?.trim() || 'https'
  const hostRaw = req.headers['x-forwarded-host'] || req.headers.host
  const host = (Array.isArray(hostRaw) ? hostRaw[0] : hostRaw)?.split(',')[0]?.trim() || 'localhost'
  const path = req.url || '/'
  if (/^https?:\/\//i.test(path)) return path
  return `${proto}://${host}${path.startsWith('/') ? path : `/${path}`}`
}

export async function runWebHandlerOnNode(
  req: NodeIncomingRequest,
  res: ServerResponse,
  handler: WebRequestHandler,
): Promise<void> {
  try {
    const method = (req.method || 'GET').toUpperCase()
    const headers = new Headers()
    for (const [key, val] of Object.entries(req.headers)) {
      if (val === undefined) continue
      if (Array.isArray(val)) {
        for (const item of val) headers.append(key, item)
      } else {
        headers.set(key, val)
      }
    }

    const { body, defaultContentType } = await readNodeRequestBody(req)
    if (defaultContentType && !headers.has('content-type')) {
      headers.set('content-type', defaultContentType)
    }

    const webReq = new Request(buildRequestUrl(req), {
      method,
      headers,
      ...(body ? { body } : {}),
    })

    const webRes = await handler(webReq)
    res.statusCode = webRes.status
    webRes.headers.forEach((value, key) => {
      const lower = key.toLowerCase()
      if (lower === 'transfer-encoding' || lower === 'content-encoding' || lower === 'content-length') return
      res.setHeader(key, value)
    })
    const payload = Buffer.from(await webRes.arrayBuffer())
    res.end(payload)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    res.statusCode = 500
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ error: `Serverless endpoint error: ${message.slice(0, 180)}`, code: 'server_error' }))
  }
}
