import diagnosticsEnvHandler from '../../netlify/functions/diagnostics-env.js'
import { runWebHandlerOnNode, type NodeIncomingRequest } from '../_nodeAdapter.js'
import type { ServerResponse } from 'node:http'

export default async function handler(req: NodeIncomingRequest, res: ServerResponse) {
  await runWebHandlerOnNode(req, res, diagnosticsEnvHandler)
}
