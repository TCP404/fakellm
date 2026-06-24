import { jsonResponse, sseTextCompletion, sseToolCallCompletion, toolCallChatCompletion } from './openai'

export function chatTextResponse(model: string, text: string, stream: boolean): Response {
    if (stream) return sseTextCompletion(model, text)
    return jsonResponse({
        id: 'chatcmpl-fakellm',
        object: 'chat.completion',
        created: 0,
        model,
        choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    })
}

export function toolCallResponse(stream: boolean, options: Parameters<typeof sseToolCallCompletion>[0]): Response {
    return stream ? sseToolCallCompletion(options) : toolCallChatCompletion(options)
}

export function openAiError(status: number, message: string): Response {
    return jsonResponse(
        { error: { message, type: 'fakellm_error', code: null } },
        { status },
    )
}
