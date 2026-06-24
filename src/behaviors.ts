import { DEFAULT_RECOVERY_TOOL, MALFORMED_TOOL_DELAY_MS, MAX_TOKENS_PARTIAL_TEXT } from './constants'
import {
    emptyFinalChatCompletion,
    maxTokensChatCompletion,
    sseEmptyFinalCompletion,
    sseMaxTokensCompletion,
} from './openai'
import { chatTextResponse, openAiError, toolCallResponse } from './responses'
import { PROVIDER_ERROR_DEFINITIONS, summarizeBehavior, type ActiveBehavior } from './state'
import type { RuntimeBehavior } from './types'

export async function dispatchBehavior(
    model: string,
    behavior: RuntimeBehavior,
    latestUserText: string,
    stream: boolean,
    tools: string[],
): Promise<Response> {
    switch (behavior.kind) {
        case 'provider-error': {
            const definition = PROVIDER_ERROR_DEFINITIONS[behavior.scene]
            return openAiError(definition.status, definition.message)
        }

        case 'slow':
            await sleep(100)
            return chatTextResponse(model, normalEcho(behavior, latestUserText), stream)

        case 'hang':
            return new Response(new ReadableStream({ start() { } }), {
                status: 200,
                headers: { 'content-type': 'text/event-stream; charset=utf-8' },
            })

        case 'max-tokens':
            if (isMaxTokensFinalizationPrompt(latestUserText)) {
                return chatTextResponse(model, receivedFromAgentMessage(latestUserText), stream)
            }
            return stream
                ? sseMaxTokensCompletion(model, MAX_TOKENS_PARTIAL_TEXT)
                : maxTokensChatCompletion(model, MAX_TOKENS_PARTIAL_TEXT)

        case 'empty-final':
            if (isEmptyFinalizationPrompt(latestUserText)) {
                return chatTextResponse(model, receivedFromAgentMessage(latestUserText), stream)
            }
            return stream ? sseEmptyFinalCompletion(model) : emptyFinalChatCompletion(model)

        case 'turn-budget':
            if (isTurnBudgetFinalizationPrompt(latestUserText)) {
                return chatTextResponse(model, receivedFromAgentMessage(latestUserText), stream)
            }
            if (!tools.includes(DEFAULT_RECOVERY_TOOL.name)) {
                return chatTextResponse(
                    model,
                    `ERR: turn-budget requires the \`${DEFAULT_RECOVERY_TOOL.name}\` tool. Latest advertised tools: ${tools.join(', ') || '(none)'}.`,
                    stream,
                )
            }
            return toolCallResponse(stream, {
                model,
                name: DEFAULT_RECOVERY_TOOL.name,
                arguments: DEFAULT_RECOVERY_TOOL.arguments,
            })

        case 'malformed-tool':
            await sleep(MALFORMED_TOOL_DELAY_MS)
            return toolCallResponse(stream, {
                model,
                name: DEFAULT_RECOVERY_TOOL.name,
                arguments: DEFAULT_RECOVERY_TOOL.arguments,
                malformed: behavior.variant,
            })

        case 'recovery-tool':
            await sleep(MALFORMED_TOOL_DELAY_MS)
            return toolCallResponse(stream, { model, name: behavior.spec.name, arguments: behavior.spec.arguments })

        case 'tool-once':
        case 'tool-on':
            if (!tools.includes(behavior.spec.name)) {
                return chatTextResponse(
                    model,
                    `ERR: tool \`${behavior.spec.name}\` is not available. Latest advertised tools: ${tools.join(', ') || '(none)'}.`,
                    stream,
                )
            }
            return toolCallResponse(stream, { model, name: behavior.spec.name, arguments: behavior.spec.arguments })

        case 'normal':
            return chatTextResponse(model, normalEcho(behavior, latestUserText), stream)
    }
}

function normalEcho(behavior: ActiveBehavior, text: string): string {
    return [
        '## fakellm response',
        '|key|value|',
        '|---|---|',
        `|behavior|${summarizeBehavior(behavior)}|`,
        '',
        `Echo: ${text || '(empty)'}`,
    ].join('\n')
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
}

function receivedFromAgentMessage(text: string): string {
    return `received from agent: \n\`\`\`\n${text}\n\`\`\`\n`
}

function isMaxTokensFinalizationPrompt(text: string): boolean {
    return text.includes('previous response was cut off by the token limit')
}

function isEmptyFinalizationPrompt(text: string): boolean {
    return text.includes('previous assistant response finished without visible answer text')
}

function isTurnBudgetFinalizationPrompt(text: string): boolean {
    return text.includes('Do not call any more tools')
}
