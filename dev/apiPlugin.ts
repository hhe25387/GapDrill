// Dev-only: serve /api/* from the Vercel function files so `vite` behaves like `vercel dev`.
import type { Plugin, ViteDevServer } from 'vite'
import { loadEnv } from 'vite'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { existsSync } from 'node:fs'
import { resolve, sep } from 'node:path'

export function vercelApi(): Plugin {
  return {
    name: 'dev-vercel-api',
    configureServer(server: ViteDevServer) {
      Object.assign(process.env, loadEnv(server.config.mode, process.cwd(), ''))
      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next) => {
        const path = req.url?.split('?')[0]
        if (!path?.startsWith('/api/')) return next()
        const apiRoot = resolve(server.config.root, 'api')
        let file: string
        try {
          file = resolve(server.config.root, `.${decodeURIComponent(path)}.ts`)
        } catch {
          res.statusCode = 400
          return res.end()
        }
        if (!file.startsWith(apiRoot + sep) || !existsSync(file)) {
          res.statusCode = 404
          return res.end()
        }
        try {
          const mod = await server.ssrLoadModule(file)
          const chunks: Buffer[] = []
          for await (const c of req) chunks.push(c as Buffer)
          const raw = Buffer.concat(chunks).toString()
          const vreq = Object.assign(req, { body: raw ? JSON.parse(raw) : undefined, query: {} })
          const vres = Object.assign(res, {
            status(code: number) { res.statusCode = code; return vres },
            json(body: unknown) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); return vres },
          })
          await mod.default(vreq, vres)
        } catch (e) {
          server.config.logger.error(String(e))
          res.statusCode = 500
          res.end()
        }
      })
    },
  }
}
