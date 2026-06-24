import type { ActiveBehavior, ToolCallSpec } from './state'

export interface FakeLlmApp {
    fetch: (request: Request) => Promise<Response>
}

export type RequestLogger = (line: string) => void

export interface FakeLlmAppOptions {
    logger?: RequestLogger
}

export interface ChatRequestBody {
    model?: string
    stream?: boolean
    messages?: ChatMessage[]
    tools?: unknown[]
}

export interface ChatMessage {
    role?: string
    content?: unknown
    tool_call_id?: string
    tool_calls?: unknown[]
}

export type RuntimeBehavior = ActiveBehavior | { kind: 'recovery-tool'; spec: ToolCallSpec }
