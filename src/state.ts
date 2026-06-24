export const PROVIDER_ERROR_SCENES = [
    'provider-auth-failed',
    'provider-permission-denied',
    'provider-billing-required',
    'provider-rate-limited',
    'provider-config-error',
    'provider-model-not-found',
    'provider-unsupported-model',
    'provider-endpoint-not-found',
    'provider-invalid-request',
    'provider-invalid-tool-schema',
    'provider-context-too-large',
    'provider-timeout',
    'provider-network-error',
    'provider-empty-response',
    'provider-gateway-error',
] as const

export type ProviderErrorScene = (typeof PROVIDER_ERROR_SCENES)[number]

export interface ProviderErrorDefinition {
    status: number
    message: string
}

export const PROVIDER_ERROR_DEFINITIONS: Record<ProviderErrorScene, ProviderErrorDefinition> = {
    'provider-auth-failed': { status: 401, message: 'Provider error: API error 401: invalid x-api-key' },
    'provider-permission-denied': { status: 403, message: 'Provider error: API error 403: permission denied' },
    'provider-billing-required': { status: 402, message: 'Provider error: API error 402: Insufficient Balance' },
    'provider-rate-limited': { status: 429, message: 'Provider error: Rate limited, retry after 5000ms' },
    'provider-config-error': { status: 400, message: 'Provider error: base_url is invalid' },
    'provider-model-not-found': { status: 404, message: 'Provider error: model not found' },
    'provider-unsupported-model': { status: 400, message: 'Provider error: unsupported model name' },
    'provider-endpoint-not-found': {
        status: 404,
        message: 'Provider error: endpoint path /v1/chat/completions was not found',
    },
    'provider-invalid-request': { status: 400, message: 'Provider error: invalid request' },
    'provider-invalid-tool-schema': {
        status: 400,
        message: 'Provider error: invalid function/tool schema for tool call',
    },
    'provider-context-too-large': {
        status: 400,
        message: 'Provider error: context window exceeds limit, request too large',
    },
    'provider-timeout': { status: 504, message: 'Provider error: gateway timeout 504 deadline exceeded' },
    'provider-network-error': { status: 502, message: 'Provider error: connection error: TLS certificate failed' },
    'provider-empty-response': { status: 502, message: 'Autocompact failed: Empty response from LLM' },
    'provider-gateway-error': { status: 503, message: 'Provider error: upstream service unavailable 503' },
}

export type MalformedToolVariant = 'empty-id' | 'empty-name'

export interface ToolCallSpec {
    name: string
    arguments: Record<string, unknown>
}

export type ActiveBehavior =
    | { kind: 'normal' }
    | { kind: 'provider-error'; scene: ProviderErrorScene }
    | { kind: 'slow' }
    | { kind: 'hang' }
    | { kind: 'max-tokens' }
    | { kind: 'empty-final' }
    | { kind: 'turn-budget' }
    | { kind: 'tool-once'; spec: ToolCallSpec }
    | { kind: 'tool-on'; spec: ToolCallSpec }
    | { kind: 'malformed-tool'; variant: MalformedToolVariant; remainingBad: number | null }

export interface RuntimeState {
    behavior: ActiveBehavior
    lastAdvertisedTools: string[]
}

export type SlashCommand =
    | { kind: 'reset' }
    | { kind: 'status' }
    | { kind: 'list-scenes' }
    | { kind: 'list-tools' }
    | { kind: 'tool-off' }
    | { kind: 'arm-scene'; scene: string }
    | { kind: 'arm-malformed-tool'; variant: string; rawCount?: string }
    | { kind: 'tool-once'; name: string; rawArguments: string }
    | { kind: 'tool-on'; name: string; rawArguments: string }

export interface ReduceResult {
    state: RuntimeState
    message: string
}

export function createInitialState(): RuntimeState {
    return { behavior: { kind: 'normal' }, lastAdvertisedTools: [] }
}

export function summarizeBehavior(behavior: ActiveBehavior): string {
    switch (behavior.kind) {
        case 'normal':
        case 'slow':
        case 'hang':
        case 'max-tokens':
        case 'empty-final':
        case 'turn-budget':
            return behavior.kind
        case 'provider-error':
            return behavior.scene
        case 'tool-once':
            return `tool-once(${behavior.spec.name})`
        case 'tool-on':
            return `tool-on(${behavior.spec.name})`
        case 'malformed-tool':
            return behavior.remainingBad === null
                ? `malformed-tool(${behavior.variant}, persistent)`
                : `malformed-tool(${behavior.variant}, remaining=${behavior.remainingBad})`
    }
}

export function parseSlashCommand(text: string): SlashCommand | null {
    const trimmed = text.trim()
    if (trimmed === '/f:reset') return { kind: 'reset' }
    if (trimmed === '/f:err') return { kind: 'status' }
    if (trimmed === '/f:errs' || trimmed === '/f:err list') return { kind: 'list-scenes' }
    if (trimmed === '/f:tools') return { kind: 'list-tools' }
    if (trimmed === '/f:tool-off') return { kind: 'tool-off' }

    const malformedTool = trimmed.match(/^\/f:err\s+tool-call\s+(\S+)(?:\s+(\S+))?$/)
    if (malformedTool) {
        return { kind: 'arm-malformed-tool', variant: malformedTool[1], rawCount: malformedTool[2] }
    }

    const scene = trimmed.match(/^\/f:err\s+(\S+)$/)
    if (scene) return { kind: 'arm-scene', scene: scene[1] }

    const toolOnce = trimmed.match(/^\/f:tool\s+(\S+)\s+(.+)$/s)
    if (toolOnce) return { kind: 'tool-once', name: toolOnce[1], rawArguments: toolOnce[2] }

    const toolOn = trimmed.match(/^\/f:tool-on\s+(\S+)\s+(.+)$/s)
    if (toolOn) return { kind: 'tool-on', name: toolOn[1], rawArguments: toolOn[2] }

    return null
}

export function reduceCommand(state: RuntimeState, command: SlashCommand): ReduceResult {
    switch (command.kind) {
        case 'reset':
            return { state: { ...state, behavior: { kind: 'normal' } }, message: 'OK: fakellm reset to normal.' }
        case 'status':
            return { state, message: `Current behavior: \`${summarizeBehavior(state.behavior)}\`.` }
        case 'list-scenes':
            return { state, message: sceneListMarkdown() }
        case 'list-tools':
            return { state, message: toolHelpMarkdown(state) }
        case 'tool-off':
            if (state.behavior.kind === 'tool-once' || state.behavior.kind === 'tool-on') {
                return {
                    state: { ...state, behavior: { kind: 'normal' } },
                    message: 'OK: disabled active tool behavior.',
                }
            }
            return { state, message: 'no active tool behavior to disable.' }
        case 'arm-scene':
            return armScene(state, command.scene)
        case 'arm-malformed-tool':
            return armMalformedTool(state, command.variant, command.rawCount)
        case 'tool-once':
            return armTool(state, command.name, command.rawArguments, false)
        case 'tool-on':
            return armTool(state, command.name, command.rawArguments, true)
    }
}

function armScene(state: RuntimeState, scene: string): ReduceResult {
    if (isProviderErrorScene(scene)) {
        return armed(state, { kind: 'provider-error', scene }, scene)
    }
    if (scene === 'slow') return armed(state, { kind: 'slow' }, scene)
    if (scene === 'hang') return armed(state, { kind: 'hang' }, scene)
    if (scene === 'max-tokens') return armed(state, { kind: 'max-tokens' }, scene)
    if (scene === 'empty-final') return armed(state, { kind: 'empty-final' }, scene)
    if (scene === 'turn-budget') return armed(state, { kind: 'turn-budget' }, scene)
    if (scene === 'tool-call-empty-id') {
        return armed(state, { kind: 'malformed-tool', variant: 'empty-id', remainingBad: null }, scene)
    }
    if (scene === 'tool-call-empty-name') {
        return armed(state, { kind: 'malformed-tool', variant: 'empty-name', remainingBad: null }, scene)
    }

    return { state, message: `ERR: unknown fake LLM scene \`${scene}\`.\n\n${sceneListMarkdown()}` }
}

function armMalformedTool(state: RuntimeState, variant: string, rawCount: string | undefined): ReduceResult {
    if (variant !== 'empty-id' && variant !== 'empty-name') {
        return { state, message: `ERR: unknown malformed tool-call variant \`${variant}\`.` }
    }

    let remainingBad: number | null = null
    if (rawCount !== undefined) {
        if (!/^\d+$/.test(rawCount)) {
            return { state, message: `ERR: malformed tool-call count must be a non-negative integer.` }
        }
        remainingBad = Number(rawCount)
    }

    return armed(
        state,
        { kind: 'malformed-tool', variant, remainingBad },
        remainingBad === null ? `tool-call ${variant}` : `tool-call ${variant} ${remainingBad}`,
    )
}

function armTool(state: RuntimeState, name: string, rawArguments: string, persistent: boolean): ReduceResult {
    let parsed: unknown
    try {
        parsed = JSON.parse(rawArguments)
    } catch (error) {
        return { state, message: `ERR: invalid JSON for tool arguments: ${(error as Error).message}` }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { state, message: 'ERR: tool arguments must be a JSON object.' }
    }
    const spec = { name, arguments: parsed as Record<string, unknown> }
    const behavior: ActiveBehavior = persistent ? { kind: 'tool-on', spec } : { kind: 'tool-once', spec }
    return {
        state: { ...state, behavior },
        message: `OK: fakellm armed ${persistent ? 'persistent' : 'one-shot'} tool \`${name}\`.`,
    }
}

function armed(state: RuntimeState, behavior: ActiveBehavior, label: string): ReduceResult {
    return {
        state: { ...state, behavior },
        message: `OK: fakellm armed behavior \`${label}\`.`,
    }
}

function isProviderErrorScene(scene: string): scene is ProviderErrorScene {
    return (PROVIDER_ERROR_SCENES as readonly string[]).includes(scene)
}

function sceneListMarkdown(): string {
    return [
        'Available fakellm scenes:',
        ...PROVIDER_ERROR_SCENES.map((scene) => `- \`${scene}\``),
        '- `slow`',
        '- `hang`',
        '- `max-tokens`',
        '- `empty-final`',
        '- `turn-budget`',
        '- `tool-call empty-id [n]`',
        '- `tool-call empty-name [n]`',
        '- `tool-call-empty-id`',
        '- `tool-call-empty-name`',
    ].join('\n')
}

function toolHelpMarkdown(state: RuntimeState): string {
    const tools = state.lastAdvertisedTools.length > 0 ? state.lastAdvertisedTools.join(', ') : '(none observed yet)'
    return [
        'Tool commands:',
        '- `/f:tool <name> <json>`',
        '- `/f:tool-on <name> <json>`',
        '- `/f:tool-off`',
        '',
        `Current behavior: \`${summarizeBehavior(state.behavior)}\``,
        `Latest advertised tools: ${tools}`,
    ].join('\n')
}
