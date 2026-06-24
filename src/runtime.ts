import { DEFAULT_RECOVERY_TOOL } from './constants'
import { contentToText } from './messages'
import {
    createInitialState,
    parseSlashCommand,
    reduceCommand,
    type RuntimeState,
} from './state'
import type { ChatMessage, RuntimeBehavior } from './types'

export function deriveBehavior(messages: ChatMessage[], tools: string[]): RuntimeBehavior {
    const state = deriveState(messages, tools)
    const behavior = state.behavior
    const commandIndex = latestStateChangingCommandIndex(messages)

    if (behavior.kind === 'tool-once' && countToolCallsAfter(messages, commandIndex, behavior.spec.name) > 0) {
        return { kind: 'normal' }
    }

    if (behavior.kind === 'malformed-tool' && behavior.remainingBad !== null) {
        const malformedCount = countMalformedToolObservationsAfter(messages, commandIndex, behavior.variant)
        const recoveryCount = countToolCallsAfter(messages, commandIndex, DEFAULT_RECOVERY_TOOL.name)
        if (malformedCount < behavior.remainingBad) {
            return { ...behavior, remainingBad: behavior.remainingBad - malformedCount }
        }
        if (recoveryCount === 0) {
            return { kind: 'recovery-tool', spec: DEFAULT_RECOVERY_TOOL }
        }
        return { kind: 'normal' }
    }

    return behavior
}

export function deriveState(messages: ChatMessage[], tools: string[]): RuntimeState {
    let state: RuntimeState = { ...createInitialState(), lastAdvertisedTools: tools }
    for (const message of messages) {
        if (message.role !== 'user') continue
        const command = parseSlashCommand(contentToText(message.content))
        if (!command) continue
        state = { ...reduceCommand(state, command).state, lastAdvertisedTools: tools }
    }
    return state
}

function latestStateChangingCommandIndex(messages: ChatMessage[]): number {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index]
        if (message.role !== 'user') continue
        const command = parseSlashCommand(contentToText(message.content))
        if (!command) continue
        if (command.kind !== 'status' && command.kind !== 'list-scenes' && command.kind !== 'list-tools') {
            return index
        }
    }
    return -1
}

function countMalformedToolObservationsAfter(
    messages: ChatMessage[],
    commandIndex: number,
    variant: 'empty-id' | 'empty-name',
): number {
    let count = 0
    for (const message of messages.slice(commandIndex + 1)) {
        if (message.role !== 'assistant') continue
        count += (Array.isArray(message.tool_calls) ? message.tool_calls : []).filter((toolCall) =>
            isMalformedToolCall(toolCall, variant),
        ).length
        const text = contentToText(message.content)
        if (variant === 'empty-name' && text.includes('malformed (empty function name)')) count += 1
        if (variant === 'empty-id' && text.includes('malformed (empty tool call id)')) count += 1
    }
    return count
}

function countToolCallsAfter(messages: ChatMessage[], commandIndex: number, name: string): number {
    let count = 0
    for (const message of messages.slice(commandIndex + 1)) {
        if (message.role !== 'assistant') continue
        count += (Array.isArray(message.tool_calls) ? message.tool_calls : []).filter(
            (toolCall) => toolCallFunctionName(toolCall) === name,
        ).length
    }
    return count
}

function isMalformedToolCall(toolCall: unknown, variant: 'empty-id' | 'empty-name'): boolean {
    if (!toolCall || typeof toolCall !== 'object') return false
    const record = toolCall as { id?: unknown; function?: { name?: unknown } }
    if (variant === 'empty-name') return record.function?.name === ''
    return typeof record.id !== 'string' || record.id.trim() === ''
}

function toolCallFunctionName(toolCall: unknown): string {
    if (!toolCall || typeof toolCall !== 'object') return ''
    const fn = (toolCall as { function?: { name?: unknown } }).function
    return typeof fn?.name === 'string' ? fn.name : ''
}
