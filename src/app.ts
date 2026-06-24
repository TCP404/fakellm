import { dispatchBehavior } from './behaviors'
import { compactBodyForLog, logRequest, type RequestLogMetadata } from './logging'
import {
    advertisedToolNames,
    isRecord,
    latestToolResultText,
    latestUserMessageIndex,
    latestUserMessageText,
} from './messages'
import { createModelsResponseBody, jsonResponse } from './openai'
import { chatTextResponse, openAiError } from './responses'
import { deriveBehavior, deriveState } from './runtime'
import { parseSlashCommand, reduceCommand } from './state'
import type { ChatRequestBody, FakeLlmApp, FakeLlmAppOptions, RequestLogger } from './types'

export type { FakeLlmApp, FakeLlmAppOptions, RequestLogger } from './types'

export function createFakeLlmApp(options: FakeLlmAppOptions = {}): FakeLlmApp {
    return {
        fetch: async (request) => handleRequest(request, options.logger),
    }
}

async function handleRequest(request: Request, logger?: RequestLogger): Promise<Response> {
    const url = new URL(request.url)
    const started = performance.now()
    const metadata: RequestLogMetadata = {}
    const response = await routeRequest(request, url, metadata)
    logRequest(logger, request.method, url.pathname, response.status, performance.now() - started, metadata)
    return response
}

async function routeRequest(
    request: Request,
    url: URL,
    logMetadata: RequestLogMetadata,
): Promise<Response> {
    if (url.pathname === '/v1/models') {
        if (request.method !== 'GET') return openAiError(405, 'Method not allowed')
        return jsonResponse(createModelsResponseBody())
    }

    if (url.pathname !== '/v1/chat/completions') {
        return openAiError(404, 'Route not found')
    }
    if (request.method !== 'POST') return openAiError(405, 'Method not allowed')

    const body = await parseChatRequestBody(request, logMetadata)
    if (body instanceof Response) return body

    const model = typeof body.model === 'string' ? body.model : 'fake-llm-fast'
    const messages = Array.isArray(body.messages) ? body.messages : []
    const stream = body.stream === true
    const tools = Array.isArray(body.tools) ? advertisedToolNames(body.tools) : []
    const latestUserText = latestUserMessageText(messages)
    logMetadata.model = model
    logMetadata.stream = stream

    const command = parseSlashCommand(latestUserText)
    if (command) {
        const priorMessages = messages.slice(0, latestUserMessageIndex(messages))
        const result = reduceCommand(deriveState(priorMessages, tools), command)
        return chatTextResponse(model, result.message, stream)
    }

    const behavior = deriveBehavior(messages, tools)
    const toolResult = latestToolResultText(messages)
    if (toolResult !== null && behavior.kind !== 'turn-budget') {
        return chatTextResponse(model, `Tool result received:\n${toolResult.slice(0, 2000)}`, stream)
    }

    return dispatchBehavior(model, behavior, latestUserText, stream, tools)
}

async function parseChatRequestBody(
    request: Request,
    logMetadata: RequestLogMetadata,
): Promise<ChatRequestBody | Response> {
    let bodyText = ''
    let rawBody: unknown
    try {
        bodyText = await request.text()
        logMetadata.body = compactBodyForLog(bodyText)
        rawBody = JSON.parse(bodyText)
    } catch {
        if (!logMetadata.body) logMetadata.body = bodyText
        return openAiError(400, 'Malformed JSON')
    }
    if (!isRecord(rawBody)) {
        return openAiError(400, 'Invalid request body')
    }
    return rawBody as ChatRequestBody
}
