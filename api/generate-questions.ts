import generateQuestionsHandler from '../netlify/functions/generate-questions'
import { runWebHandlerOnNode, type NodeIncomingRequest } from './_nodeAdapter'
import type { ServerResponse } from 'node:http'

export default async function handler(req: NodeIncomingRequest, res: ServerResponse) {
  await runWebHandlerOnNode(req, res, generateQuestionsHandler)
}
