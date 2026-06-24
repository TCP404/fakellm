import type { MalformedToolVariant } from './state'

export const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' }
export const SSE_HEADERS = {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
}

export interface OpenAiModel {
    id: string
    object: 'model'
    created: number
    owned_by: string
}

export interface ModelsResponseBody {
    object: 'list'
    data: OpenAiModel[]
}

export interface ToolCallCompletionOptions {
    model: string
    name: string
    arguments: Record<string, unknown>
    malformed?: MalformedToolVariant
}

export function createModelsResponseBody(): ModelsResponseBody {
    return {
        object: 'list',
        data: [
            { id: 'fake-llm-fast', object: 'model', created: 0, owned_by: 'fakellm' },
            { id: 'fake-llm-slow', object: 'model', created: 0, owned_by: 'fakellm' },
        ],
    }
}

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
    return new Response(JSON.stringify(body), {
        ...init,
        headers: { ...JSON_HEADERS, ...(init.headers || {}) },
    })
}

export function sseJsonFrame(value: unknown): string {
    return `data: ${JSON.stringify(value)}\n\n`
}

export function sseDoneFrame(): string {
    return 'data: [DONE]\n\n'
}

export function sseTextCompletion(model: string, text: string): Response {
    return sseResponse([
        chunk(model, { role: 'assistant' }),
        chunk(model, { content: text }),
        finishChunk(model, 'stop'),
        usageChunk(model),
        '[DONE]',
    ])
}

export function sseMaxTokensCompletion(model: string, text: string): Response {
    return sseResponse([
        chunk(model, { role: 'assistant' }),
        chunk(model, { content: text }),
        finishChunk(model, 'length'),
        usageChunk(model),
        '[DONE]',
    ])
}

export function sseEmptyFinalCompletion(model: string): Response {
    return sseResponse([
        chunk(model, { role: 'assistant' }),
        finishChunk(model, 'stop'),
        usageChunk(model),
        '[DONE]',
    ])
}

export async function delayedTextCompletion(model: string, text: string, delayMs: number): Promise<Response> {
    await new Promise((resolve) => setTimeout(resolve, delayMs))
    return sseTextCompletion(model, text)
}

export function sseToolCallCompletion(options: ToolCallCompletionOptions): Response {
    const toolCall = streamToolCallPayload(options)

    return sseResponse([
        chunk(options.model, { role: 'assistant' }),
        chunk(options.model, { tool_calls: [toolCall] }),
        finishChunk(options.model, 'tool_calls'),
        usageChunk(options.model),
        '[DONE]',
    ])
}

export function toolCallChatCompletion(options: ToolCallCompletionOptions): Response {
    return jsonResponse({
        id: 'chatcmpl-fakellm',
        object: 'chat.completion',
        created: 0,
        model: options.model,
        choices: [
            {
                index: 0,
                message: { role: 'assistant', content: null, tool_calls: [chatToolCallPayload(options)] },
                finish_reason: 'tool_calls',
            },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    })
}

export function maxTokensChatCompletion(model: string, text: string): Response {
    return jsonResponse({
        id: 'chatcmpl-fakellm',
        object: 'chat.completion',
        created: 0,
        model,
        choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'length' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    })
}

export function emptyFinalChatCompletion(model: string): Response {
    return jsonResponse({
        id: 'chatcmpl-fakellm',
        object: 'chat.completion',
        created: 0,
        model,
        choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    })
}

export function sseResponse(items: Array<unknown | '[DONE]'>): Response {
    const body = items.map((item) => (item === '[DONE]' ? sseDoneFrame() : sseJsonFrame(item))).join('')
    return new Response(body, { status: 200, headers: SSE_HEADERS })
}

function streamToolCallPayload(options: ToolCallCompletionOptions): Record<string, unknown> {
    const toolCall: Record<string, unknown> = {
        index: 0,
        type: 'function',
        function: {
            name: options.malformed === 'empty-name' ? '' : options.name,
            arguments: JSON.stringify(options.arguments),
        },
    }
    if (options.malformed !== 'empty-id') {
        toolCall.id = 'call_fakellm_1'
    }
    return toolCall
}

function chatToolCallPayload(options: ToolCallCompletionOptions): Record<string, unknown> {
    const toolCall: Record<string, unknown> = {
        type: 'function',
        function: {
            name: options.malformed === 'empty-name' ? '' : options.name,
            arguments: JSON.stringify(options.arguments),
        },
    }
    if (options.malformed !== 'empty-id') {
        toolCall.id = 'call_fakellm_1'
    }
    return toolCall
}

function chunk(model: string, delta: Record<string, unknown>): unknown {
    return {
        id: 'chatcmpl-fakellm',
        object: 'chat.completion.chunk',
        created: 0,
        model,
        choices: [{ index: 0, delta, finish_reason: null }],
    }
}

function finishChunk(model: string, finishReason: 'stop' | 'tool_calls' | 'length'): unknown {
    return {
        id: 'chatcmpl-fakellm',
        object: 'chat.completion.chunk',
        created: 0,
        model,
        choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
    }
}

function usageChunk(model: string): unknown {
    return {
        id: 'chatcmpl-fakellm',
        object: 'chat.completion.chunk',
        created: 0,
        model,
        choices: [],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }
}
