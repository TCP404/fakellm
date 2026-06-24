import { describe, expect, test } from 'bun:test'
import {
    createInitialState,
    parseSlashCommand,
    reduceCommand,
    summarizeBehavior,
} from './src/state'
import {
    createModelsResponseBody,
    sseEmptyFinalCompletion,
    sseDoneFrame,
    sseJsonFrame,
    sseMaxTokensCompletion,
    sseTextCompletion,
    sseToolCallCompletion,
} from './src/openai'
import { createFakeLlmApp } from './src/app'

interface ModelsResponseForTest {
    data: Array<{ id: string }>
}

interface ChatResponseForTest {
    choices: Array<{ message: { content: string } }>
}

interface ToolChatResponseForTest {
    choices: Array<{
        finish_reason: string
        message: {
            content: null
            tool_calls: Array<{
                id?: string
                index?: number
                function: { name: string; arguments: string }
            }>
        }
    }>
}

describe('fakellm state reducer', () => {
    test('starts in normal state', () => {
        const state = createInitialState()
        expect(state.behavior).toEqual({ kind: 'normal' })
        expect(state.lastAdvertisedTools).toEqual([])
    })

    test('arms provider error scenes and reset returns to normal', () => {
        let state = createInitialState()
        const arm = parseSlashCommand('/f:err provider-rate-limited')
        expect(arm).toEqual({ kind: 'arm-scene', scene: 'provider-rate-limited' })

        let result = reduceCommand(state, arm!)
        state = result.state
        expect(state.behavior).toEqual({ kind: 'provider-error', scene: 'provider-rate-limited' })
        expect(result.message).toContain('armed behavior `provider-rate-limited`')

        result = reduceCommand(state, parseSlashCommand('/f:reset')!)
        expect(result.state.behavior).toEqual({ kind: 'normal' })
        expect(result.message).toContain('reset to normal')
    })

    test('arms behavior scenes as explicit behavior states', () => {
        expect(reduceCommand(createInitialState(), parseSlashCommand('/f:err slow')!).state.behavior).toEqual({
            kind: 'slow',
        })
        expect(reduceCommand(createInitialState(), parseSlashCommand('/f:err hang')!).state.behavior).toEqual({
            kind: 'hang',
        })
        expect(
            reduceCommand(createInitialState(), parseSlashCommand('/f:err tool-call-empty-id')!).state.behavior,
        ).toEqual({ kind: 'malformed-tool', variant: 'empty-id', remainingBad: null })
        expect(
            reduceCommand(createInitialState(), parseSlashCommand('/f:err tool-call-empty-name')!).state.behavior,
        ).toEqual({ kind: 'malformed-tool', variant: 'empty-name', remainingBad: null })
        expect(
            reduceCommand(createInitialState(), parseSlashCommand('/f:err tool-call empty-name')!).state.behavior,
        ).toEqual({ kind: 'malformed-tool', variant: 'empty-name', remainingBad: null })
        expect(
            reduceCommand(createInitialState(), parseSlashCommand('/f:err tool-call empty-id 2')!).state.behavior,
        ).toEqual({ kind: 'malformed-tool', variant: 'empty-id', remainingBad: 2 })
        expect(reduceCommand(createInitialState(), parseSlashCommand('/f:err max-tokens')!).state.behavior).toEqual({
            kind: 'max-tokens',
        })
        expect(reduceCommand(createInitialState(), parseSlashCommand('/f:err empty-final')!).state.behavior).toEqual({
            kind: 'empty-final',
        })
        expect(reduceCommand(createInitialState(), parseSlashCommand('/f:err turn-budget')!).state.behavior).toEqual({
            kind: 'turn-budget',
        })
    })

    test('arms one-shot and persistent tool behavior', () => {
        const once = reduceCommand(
            createInitialState(),
            parseSlashCommand('/f:tool Read {"file_path":"README.md"}')!,
        ).state
        expect(once.behavior).toEqual({
            kind: 'tool-once',
            spec: { name: 'Read', arguments: { file_path: 'README.md' } },
        })

        const persistent = reduceCommand(
            createInitialState(),
            parseSlashCommand('/f:tool-on Bash {"command":"pwd"}')!,
        ).state
        expect(persistent.behavior).toEqual({
            kind: 'tool-on',
            spec: { name: 'Bash', arguments: { command: 'pwd' } },
        })
    })

    test('tool-off only changes active tool behavior', () => {
        const toolState = reduceCommand(
            createInitialState(),
            parseSlashCommand('/f:tool Read {"file_path":"README.md"}')!,
        ).state
        expect(reduceCommand(toolState, parseSlashCommand('/f:tool-off')!).state.behavior).toEqual({ kind: 'normal' })

        const errorState = reduceCommand(createInitialState(), parseSlashCommand('/f:err provider-auth-failed')!).state
        const result = reduceCommand(errorState, parseSlashCommand('/f:tool-off')!)
        expect(result.state.behavior).toEqual({ kind: 'provider-error', scene: 'provider-auth-failed' })
        expect(result.message).toContain('no active tool behavior')
    })

    test('status, scene list, and tools commands preserve behavior', () => {
        const state = {
            behavior: { kind: 'provider-error' as const, scene: 'provider-auth-failed' as const },
            lastAdvertisedTools: ['Read', 'Bash'],
        }
        expect(reduceCommand(state, parseSlashCommand('/f:err')!).state).toEqual(state)
        expect(reduceCommand(state, parseSlashCommand('/f:errs')!).message).toContain('provider-rate-limited')
        expect(reduceCommand(state, parseSlashCommand('/f:tools')!).message).toContain('Read')
    })

    test('unknown scene and invalid tool json preserve behavior', () => {
        const state = createInitialState()
        const unknown = reduceCommand(state, parseSlashCommand('/f:err nope')!)
        expect(unknown.state).toEqual(state)
        expect(unknown.message).toContain('unknown fake LLM scene `nope`')

        const invalid = reduceCommand(state, parseSlashCommand('/f:tool Read {bad-json')!)
        expect(invalid.state).toEqual(state)
        expect(invalid.message).toContain('invalid JSON')
    })

    test('summarizes behavior for command responses', () => {
        expect(summarizeBehavior({ kind: 'normal' })).toBe('normal')
        expect(summarizeBehavior({ kind: 'malformed-tool', variant: 'empty-name', remainingBad: null })).toBe(
            'malformed-tool(empty-name, persistent)',
        )
        expect(summarizeBehavior({ kind: 'malformed-tool', variant: 'empty-name', remainingBad: 2 })).toBe(
            'malformed-tool(empty-name, remaining=2)',
        )
        expect(summarizeBehavior({ kind: 'max-tokens' })).toBe('max-tokens')
        expect(summarizeBehavior({ kind: 'empty-final' })).toBe('empty-final')
        expect(summarizeBehavior({ kind: 'turn-budget' })).toBe('turn-budget')
    })
})

describe('OpenAI-compatible response helpers', () => {
    test('returns fake models in OpenAI list format', () => {
        const body = createModelsResponseBody()
        expect(body.object).toBe('list')
        expect(body.data.map((model) => model.id)).toEqual(['fake-llm-fast', 'fake-llm-slow'])
    })

    test('formats SSE JSON and done frames', () => {
        expect(sseJsonFrame({ hello: 'world' })).toBe('data: {"hello":"world"}\n\n')
        expect(sseDoneFrame()).toBe('data: [DONE]\n\n')
    })

    test('streams text completion with usage and done', async () => {
        const response = sseTextCompletion('fake-llm-fast', 'hello')
        const text = await response.text()
        expect(response.headers.get('content-type')).toContain('text/event-stream')
        expect(text).toContain('"content":"hello"')
        expect(text).toContain('"finish_reason":"stop"')
        expect(text).toContain('"usage"')
        expect(text).toContain('data: [DONE]')
    })

    test('streams max-token and empty-final completions', async () => {
        const maxTokens = await sseMaxTokensCompletion('fake-llm-fast', 'partial answer').text()
        expect(maxTokens).toContain('"content":"partial answer"')
        expect(maxTokens).toContain('"finish_reason":"length"')
        expect(maxTokens).toContain('data: [DONE]')

        const emptyFinal = await sseEmptyFinalCompletion('fake-llm-fast').text()
        expect(emptyFinal).toContain('"finish_reason":"stop"')
        expect(emptyFinal).not.toContain('"content":"')
        expect(emptyFinal).toContain('data: [DONE]')
    })

    test('streams well-formed tool call completion', async () => {
        const response = sseToolCallCompletion({
            model: 'fake-llm-fast',
            name: 'Read',
            arguments: { file_path: 'README.md' },
        })
        const text = await response.text()
        expect(text).toContain('"tool_calls"')
        expect(text).toContain('"id":"call_fakellm_1"')
        expect(text).toContain('"name":"Read"')
        expect(text).toContain('\\"file_path\\":\\"README.md\\"')
        expect(text).toContain('"finish_reason":"tool_calls"')
        expect(text).toContain('data: [DONE]')
    })

    test('streams malformed tool calls with one bad field only', async () => {
        const emptyId = await sseToolCallCompletion({
            model: 'fake-llm-fast',
            name: 'Read',
            arguments: { file_path: 'README.md' },
            malformed: 'empty-id',
        }).text()
        expect(emptyId).not.toContain('"id":"call_fakellm_1"')
        expect(emptyId).toContain('"name":"Read"')

        const emptyName = await sseToolCallCompletion({
            model: 'fake-llm-fast',
            name: 'Read',
            arguments: { file_path: 'README.md' },
            malformed: 'empty-name',
        }).text()
        expect(emptyName).toContain('"id":"call_fakellm_1"')
        expect(emptyName).toContain('"name":""')
    })
})

describe('fakellm HTTP routes', () => {
    test('derives behavior from request history without leaking across conversations', async () => {
        const app = createFakeLlmApp()

        const armedHistory = [
            { role: 'user', content: '/f:err tool-call empty-name' },
            { role: 'assistant', content: 'OK: fakellm armed behavior `tool-call empty-name`.' },
            { role: 'user', content: 'session a follow-up' },
        ]
        const isolatedHistory = [{ role: 'user', content: 'session b normal' }]

        const malformed = await app.fetch(chatRequest({ messages: armedHistory }))
        const malformedText = await malformed.text()
        expect(malformedText).toContain('"tool_calls"')
        expect(malformedText).toContain('"name":""')

        const normal = await app.fetch(chatRequest({ messages: isolatedHistory }))
        const normalText = await normal.text()
        expect(normalText).toContain('Echo: session b normal')
        expect(normalText).not.toContain('"tool_calls"')
    })

    test('bounded malformed tool-call behavior is counted from request history', async () => {
        const app = createFakeLlmApp()
        const messages = [
            { role: 'user', content: '/f:err tool-call empty-name 2' },
            { role: 'assistant', content: 'OK: fakellm armed behavior `tool-call empty-name 2`.' },
            { role: 'user', content: 'first' },
            {
                role: 'assistant',
                tool_calls: [
                    {
                        id: 'call_fakellm_1',
                        type: 'function',
                        function: { name: '', arguments: '{"file_path":"README.md"}' },
                    },
                ],
            },
            { role: 'tool', tool_call_id: 'call_fakellm_1', content: 'Unknown tool: ' },
            { role: 'user', content: 'second' },
            {
                role: 'assistant',
                tool_calls: [
                    {
                        id: 'call_fakellm_1',
                        type: 'function',
                        function: { name: '', arguments: '{"file_path":"README.md"}' },
                    },
                ],
            },
            { role: 'tool', tool_call_id: 'call_fakellm_1', content: 'Unknown tool: ' },
            { role: 'user', content: 'recover now' },
        ]

        const response = await app.fetch(chatRequest({ messages }))
        const text = await response.text()

        expect(text).toContain('"tool_calls"')
        expect(text).toContain('"name":"Read"')
        expect(text).not.toContain('"name":""')
    })

    test('logs request method path status timing and chat metadata', async () => {
        const logs: string[] = []
        const app = createFakeLlmApp({ logger: (line) => logs.push(line) })

        const response = await chat(app, 'log this request')
        await response.text()

        expect(logs).toHaveLength(1)
        expect(logs[0]).toContain('[fakellm]')
        expect(logs[0]).toContain('POST /v1/chat/completions 200')
        expect(logs[0]).toContain('ms')
        expect(logs[0]).toContain('model=fake-llm-fast')
        expect(logs[0]).toContain('stream=true')
        expect(logs[0]).toContain('body=')
        expect(logs[0]).toContain('"content":"log this request"')
    })

    test('GET /v1/models returns model list', async () => {
        const app = createFakeLlmApp()
        const response = await app.fetch(new Request('http://127.0.0.1:8787/v1/models'))
        const body = (await response.json()) as ModelsResponseForTest
        expect(response.status).toBe(200)
        expect(body.data.map((model: { id: string }) => model.id)).toEqual(['fake-llm-fast', 'fake-llm-slow'])
    })

    test('POST /v1/chat/completions streams normal echo', async () => {
        const app = createFakeLlmApp()
        const response = await app.fetch(
            new Request('http://127.0.0.1:8787/v1/chat/completions', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'fake-llm-fast',
                    stream: true,
                    messages: [{ role: 'user', content: 'hello fake' }],
                }),
            }),
        )
        const text = await response.text()
        expect(response.status).toBe(200)
        expect(text).toContain('## fakellm response')
        expect(text).toContain('Echo: hello fake')
        expect(text).toContain('data: [DONE]')
    })

    test('returns non-streaming chat response when stream is false', async () => {
        const app = createFakeLlmApp()
        const response = await app.fetch(
            new Request('http://127.0.0.1:8787/v1/chat/completions', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'fake-llm-fast',
                    stream: false,
                    messages: [{ role: 'user', content: 'hello sync' }],
                }),
            }),
        )
        const body = (await response.json()) as ChatResponseForTest
        expect(response.status).toBe(200)
        expect(body.choices[0].message.content).toContain('Echo: hello sync')
    })

    test('returns structured errors for malformed JSON, unknown routes, and wrong methods', async () => {
        const app = createFakeLlmApp()

        const malformed = await app.fetch(
            new Request('http://127.0.0.1:8787/v1/chat/completions', { method: 'POST', body: '{bad' }),
        )
        expect(malformed.status).toBe(400)
        expect(await malformed.text()).toContain('Malformed JSON')

        const missing = await app.fetch(new Request('http://127.0.0.1:8787/nope'))
        expect(missing.status).toBe(404)
        expect(await missing.text()).toContain('Route not found')

        const wrongMethod = await app.fetch(
            new Request('http://127.0.0.1:8787/v1/chat/completions', { method: 'GET' }),
        )
        expect(wrongMethod.status).toBe(405)
        expect(await wrongMethod.text()).toContain('Method not allowed')
    })
})

describe('fakellm active behavior scenes', () => {
    test('provider rate limit scene returns 429 until reset', async () => {
        const app = createFakeLlmApp()
        const armed = [
            { role: 'user', content: '/f:err provider-rate-limited' },
            { role: 'assistant', content: 'OK: fakellm armed behavior `provider-rate-limited`.' },
        ]

        const limited = await app.fetch(chatRequest({ messages: [...armed, { role: 'user', content: 'trigger rate limit' }] }))
        expect(limited.status).toBe(429)
        expect(await limited.text()).toContain('Rate limited')

        const reset = await app.fetch(chatRequest({ messages: [...armed, { role: 'user', content: '/f:reset' }] }))
        expect(await reset.text()).toContain('reset to normal')

        const normal = await app.fetch(
            chatRequest({
                messages: [
                    ...armed,
                    { role: 'user', content: '/f:reset' },
                    { role: 'assistant', content: 'OK: fakellm reset to normal.' },
                    { role: 'user', content: 'after reset' },
                ],
            }),
        )
        expect(normal.status).toBe(200)
        expect(await normal.text()).toContain('Echo: after reset')
    })

    test('provider auth scene returns 401 with stable classifier text', async () => {
        const app = createFakeLlmApp()
        const response = await app.fetch(
            chatRequest({
                messages: [
                    { role: 'user', content: '/f:err provider-auth-failed' },
                    { role: 'assistant', content: 'OK: fakellm armed behavior `provider-auth-failed`.' },
                    { role: 'user', content: 'bad key' },
                ],
            }),
        )
        expect(response.status).toBe(401)
        expect(await response.text()).toContain('invalid x-api-key')
    })

    test('slow scene delays and then echoes', async () => {
        const app = createFakeLlmApp()
        const started = performance.now()
        const response = await app.fetch(
            chatRequest({
                messages: [
                    { role: 'user', content: '/f:err slow' },
                    { role: 'assistant', content: 'OK: fakellm armed behavior `slow`.' },
                    { role: 'user', content: 'slow hello' },
                ],
            }),
        )
        const elapsed = performance.now() - started
        expect(response.status).toBe(200)
        expect(elapsed).toBeGreaterThanOrEqual(100)
        expect(await response.text()).toContain('Echo: slow hello')
    })

    test('malformed tool scenes stream target bad field only', async () => {
        const app = createFakeLlmApp()

        const emptyId = await (
            await app.fetch(
                chatRequest({
                    messages: [
                        { role: 'user', content: '/f:err tool-call-empty-id' },
                        { role: 'assistant', content: 'OK: fakellm armed behavior `tool-call-empty-id`.' },
                        { role: 'user', content: 'call malformed' },
                    ],
                }),
            )
        ).text()
        expect(emptyId).not.toContain('"id":"call_fakellm_1"')
        expect(emptyId).toContain('"name":"Read"')

        const emptyName = await (
            await app.fetch(
                chatRequest({
                    messages: [
                        { role: 'user', content: '/f:err tool-call-empty-name' },
                        { role: 'assistant', content: 'OK: fakellm armed behavior `tool-call-empty-name`.' },
                        { role: 'user', content: 'call malformed' },
                    ],
                }),
            )
        ).text()
        expect(emptyName).toContain('"id":"call_fakellm_1"')
        expect(emptyName).toContain('"name":""')
    })

    test('max-tokens scene streams length finish then finalizes on control prompt', async () => {
        const app = createFakeLlmApp()
        const armed = [
            { role: 'user', content: '/f:err max-tokens' },
            { role: 'assistant', content: 'OK: fakellm armed behavior `max-tokens`.' },
        ]

        const truncated = await (
            await app.fetch(chatRequest({ messages: [...armed, { role: 'user', content: 'write a long answer' }] }))
        ).text()
        expect(truncated).toContain('fakellm partial response before max_tokens')
        expect(truncated).toContain('fakellm partial response before max_tokens\\n')
        expect(truncated).toContain('"finish_reason":"length"')

        const finalized = await (
            await app.fetch(
                chatRequest({
                    messages: [
                        ...armed,
                        { role: 'user', content: 'write a long answer' },
                        { role: 'assistant', content: 'fakellm partial response before max_tokens' },
                        {
                            role: 'user',
                            content:
                                'The previous response was cut off by the token limit. Finish the answer now. Do not call any tools.',
                        },
                    ],
                }),
            )
        ).text()
        expect(finalized).toContain('received from agent: \\n```\\n')
        expect(finalized).toContain(
            'The previous response was cut off by the token limit. Finish the answer now. Do not call any tools.',
        )
        expect(finalized).toContain('\\n```')
        expect(finalized).not.toContain('Finalized after fakellm max-tokens scene.')
        expect(finalized).toContain('"finish_reason":"stop"')
    })

    test('empty-final scene streams no visible text then finalizes on control prompt', async () => {
        const app = createFakeLlmApp()
        const armed = [
            { role: 'user', content: '/f:err empty-final' },
            { role: 'assistant', content: 'OK: fakellm armed behavior `empty-final`.' },
        ]

        const empty = await (
            await app.fetch(chatRequest({ messages: [...armed, { role: 'user', content: 'answer invisibly' }] }))
        ).text()
        expect(empty).toContain('"finish_reason":"stop"')
        expect(empty).not.toContain('"content":"')

        const finalized = await (
            await app.fetch(
                chatRequest({
                    messages: [
                        ...armed,
                        { role: 'user', content: 'answer invisibly' },
                        {
                            role: 'user',
                            content:
                                'The previous assistant response finished without visible answer text. Provide a concise visible answer now. Do not send reasoning only. Do not call any tools.',
                        },
                    ],
                }),
            )
        ).text()
        expect(finalized).toContain('received from agent: \\n```\\n')
        expect(finalized).toContain(
            'The previous assistant response finished without visible answer text. Provide a concise visible answer now. Do not send reasoning only. Do not call any tools.',
        )
        expect(finalized).toContain('\\n```')
        expect(finalized).not.toContain('Finalized after fakellm empty-final scene.')
        expect(finalized).toContain('"finish_reason":"stop"')
    })

    test('turn-budget scene calls a tool then displays the turn-budget control prompt', async () => {
        const app = createFakeLlmApp()
        const armed = [
            { role: 'user', content: '/f:err turn-budget' },
            { role: 'assistant', content: 'OK: fakellm armed behavior `turn-budget`.' },
        ]
        const tools = { tools: [{ type: 'function', function: { name: 'Read', parameters: { type: 'object' } } }] }

        const toolRound = await (
            await app.fetch(chatRequest({ messages: [...armed, { role: 'user', content: 'use one turn' }], ...tools }))
        ).text()
        expect(toolRound).toContain('"tool_calls"')
        expect(toolRound).toContain('"name":"Read"')
        expect(toolRound).toContain('"finish_reason":"tool_calls"')

        const finalized = await (
            await app.fetch(
                chatRequest({
                    messages: [
                        ...armed,
                        { role: 'user', content: 'use one turn' },
                        {
                            role: 'assistant',
                            tool_calls: [
                                {
                                    id: 'call_fakellm_1',
                                    type: 'function',
                                    function: { name: 'Read', arguments: '{"file_path":"README.md"}' },
                                },
                            ],
                        },
                        { role: 'tool', tool_call_id: 'call_fakellm_1', content: 'README contents' },
                        {
                            role: 'user',
                            content:
                                'Do not call any more tools. Use the tool results already provided and give the final answer now.',
                        },
                    ],
                    ...tools,
                }),
            )
        ).text()
        expect(finalized).toContain('received from agent: \\n```\\n')
        expect(finalized).toContain(
            'Do not call any more tools. Use the tool results already provided and give the final answer now.',
        )
        expect(finalized).toContain('\\n```')
        expect(finalized).toContain('"finish_reason":"stop"')
    })

    test('turn-budget scene keeps calling tools after tool results until agent finalizes', async () => {
        const app = createFakeLlmApp()
        const tools = { tools: [{ type: 'function', function: { name: 'Read', parameters: { type: 'object' } } }] }

        const response = await app.fetch(
            chatRequest({
                messages: [
                    { role: 'user', content: '/f:err turn-budget' },
                    { role: 'assistant', content: 'OK: fakellm armed behavior `turn-budget`.' },
                    { role: 'user', content: 'use one turn' },
                    {
                        role: 'assistant',
                        tool_calls: [
                            {
                                id: 'call_fakellm_1',
                                type: 'function',
                                function: { name: 'Read', arguments: '{"file_path":"README.md"}' },
                            },
                        ],
                    },
                    { role: 'tool', tool_call_id: 'call_fakellm_1', content: 'README contents' },
                ],
                ...tools,
            }),
        )
        const text = await response.text()

        expect(text).toContain('"tool_calls"')
        expect(text).toContain('"name":"Read"')
        expect(text).not.toContain('Tool result received:')
    })

    test('bounded malformed tool-call scene sleeps for each bad and good response then resets', async () => {
        const app = createFakeLlmApp()
        const armed = [
            { role: 'user', content: '/f:err tool-call empty-name 2' },
            { role: 'assistant', content: 'OK: fakellm armed behavior `tool-call empty-name 2`.' },
        ]

        const firstStarted = performance.now()
        const first = await (await app.fetch(chatRequest({ messages: [...armed, { role: 'user', content: 'bad one' }] }))).text()
        expect(performance.now() - firstStarted).toBeGreaterThanOrEqual(500)
        expect(first).toContain('"name":""')

        const firstObserved = [
            ...armed,
            { role: 'user', content: 'bad one' },
            {
                role: 'assistant',
                tool_calls: [
                    {
                        id: 'call_fakellm_1',
                        type: 'function',
                        function: { name: '', arguments: '{"file_path":"README.md"}' },
                    },
                ],
            },
            { role: 'tool', tool_call_id: 'call_fakellm_1', content: 'Unknown tool: ' },
        ]
        const secondStarted = performance.now()
        const second = await (
            await app.fetch(chatRequest({ messages: [...firstObserved, { role: 'user', content: 'bad two' }] }))
        ).text()
        expect(performance.now() - secondStarted).toBeGreaterThanOrEqual(500)
        expect(second).toContain('"name":""')

        const secondObserved = [
            ...firstObserved,
            { role: 'user', content: 'bad two' },
            {
                role: 'assistant',
                tool_calls: [
                    {
                        id: 'call_fakellm_1',
                        type: 'function',
                        function: { name: '', arguments: '{"file_path":"README.md"}' },
                    },
                ],
            },
            { role: 'tool', tool_call_id: 'call_fakellm_1', content: 'Unknown tool: ' },
        ]
        const thirdStarted = performance.now()
        const third = await (
            await app.fetch(chatRequest({ messages: [...secondObserved, { role: 'user', content: 'good after bad' }] }))
        ).text()
        expect(performance.now() - thirdStarted).toBeGreaterThanOrEqual(500)
        expect(third).toContain('"name":"Read"')
        expect(third).not.toContain('"name":""')

        const after = await (
            await app.fetch(
                chatRequest({
                    messages: [
                        ...secondObserved,
                        { role: 'user', content: 'good after bad' },
                        {
                            role: 'assistant',
                            tool_calls: [
                                {
                                    id: 'call_fakellm_1',
                                    type: 'function',
                                    function: { name: 'Read', arguments: '{"file_path":"README.md"}' },
                                },
                            ],
                        },
                        { role: 'tool', tool_call_id: 'call_fakellm_1', content: 'README contents' },
                        { role: 'user', content: 'after reset' },
                    ],
                }),
            )
        ).text()
        expect(after).toContain('Echo: after reset')
    })
})

function chat(app: ReturnType<typeof createFakeLlmApp>, text: string, extra: Record<string, unknown> = {}): Promise<Response> {
    return app.fetch(chatRequest({ messages: [{ role: 'user', content: text }], ...extra }))
}

function chatRequest(body: Record<string, unknown>): Request {
    return new Request('http://127.0.0.1:8787/v1/chat/completions', {
        method: 'POST',
        body: JSON.stringify({
            model: 'fake-llm-fast',
            stream: true,
            ...body,
        }),
    })
}

describe('fakellm tool loop behavior', () => {
    test('one-shot tool call requires advertised tool and resets after use', async () => {
        const app = createFakeLlmApp()
        const armed = [
            { role: 'user', content: '/f:tool Read {"file_path":"README.md"}' },
            { role: 'assistant', content: 'OK: fakellm armed one-shot tool `Read`.' },
        ]

        const unavailable = await app.fetch(chatRequest({ messages: [...armed, { role: 'user', content: 'call without tools' }] }))
        expect(await unavailable.text()).toContain('tool `Read` is not available')

        const toolResponse = await app.fetch(chatRequest({
            messages: [...armed, { role: 'user', content: 'call with tools' }],
            tools: [{ type: 'function', function: { name: 'Read', parameters: { type: 'object' } } }],
        }))
        const toolText = await toolResponse.text()
        expect(toolText).toContain('"tool_calls"')
        expect(toolText).toContain('"name":"Read"')

        const after = await app.fetch(chatRequest({
            messages: [
                ...armed,
                { role: 'user', content: 'call with tools' },
                {
                    role: 'assistant',
                    tool_calls: [
                        {
                            id: 'call_fakellm_1',
                            type: 'function',
                            function: { name: 'Read', arguments: '{"file_path":"README.md"}' },
                        },
                    ],
                },
                { role: 'tool', tool_call_id: 'call_fakellm_1', content: 'README contents' },
                { role: 'user', content: 'after one shot' },
            ],
            tools: [{ type: 'function', function: { name: 'Read', parameters: { type: 'object' } } }],
        }))
        expect(await after.text()).toContain('Echo: after one shot')
    })

    test('persistent tool call remains active until tool-off', async () => {
        const app = createFakeLlmApp()
        const armed = [
            { role: 'user', content: '/f:tool-on Read {"file_path":"README.md"}' },
            { role: 'assistant', content: 'OK: fakellm armed persistent tool `Read`.' },
        ]
        const tools = { tools: [{ type: 'function', function: { name: 'Read', parameters: { type: 'object' } } }] }

        expect(await (await app.fetch(chatRequest({ messages: [...armed, { role: 'user', content: 'first' }], ...tools }))).text()).toContain('"tool_calls"')
        expect(await (await app.fetch(chatRequest({
            messages: [
                ...armed,
                { role: 'user', content: 'first' },
                {
                    role: 'assistant',
                    tool_calls: [
                        {
                            id: 'call_fakellm_1',
                            type: 'function',
                            function: { name: 'Read', arguments: '{"file_path":"README.md"}' },
                        },
                    ],
                },
                { role: 'tool', tool_call_id: 'call_fakellm_1', content: 'README contents' },
                { role: 'user', content: 'second' },
            ],
            ...tools,
        }))).text()).toContain('"tool_calls"')

        expect(await (await app.fetch(chatRequest({
            messages: [
                ...armed,
                { role: 'user', content: '/f:tool-off' },
                { role: 'assistant', content: 'OK: disabled active tool behavior.' },
                { role: 'user', content: 'after off' },
            ],
            ...tools,
        }))).text()).toContain('Echo: after off')
    })

    test('tool result turns are continuations and do not recursively call tools', async () => {
        const app = createFakeLlmApp()
        const response = await app.fetch(
            new Request('http://127.0.0.1:8787/v1/chat/completions', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'fake-llm-fast',
                    stream: true,
                    messages: [
                        { role: 'user', content: '/f:tool-on Read {"file_path":"README.md"}' },
                        { role: 'assistant', content: 'OK: fakellm armed persistent tool `Read`.' },
                        { role: 'user', content: 'call read' },
                        {
                            role: 'assistant',
                            tool_calls: [
                                {
                                    id: 'call_fakellm_1',
                                    type: 'function',
                                    function: { name: 'Read', arguments: '{"file_path":"README.md"}' },
                                },
                            ],
                        },
                        { role: 'tool', tool_call_id: 'call_fakellm_1', content: 'README contents here' },
                    ],
                    tools: [{ type: 'function', function: { name: 'Read', parameters: { type: 'object' } } }],
                }),
            }),
        )
        const text = await response.text()
        expect(text).toContain('Tool result received:')
        expect(text).toContain('README contents here')
        expect(text).not.toContain('"tool_calls"')
    })

    test('empty tool result turns are continuations and do not recursively call tools', async () => {
        const app = createFakeLlmApp()
        const response = await app.fetch(
            new Request('http://127.0.0.1:8787/v1/chat/completions', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'fake-llm-fast',
                    stream: true,
                    messages: [
                        { role: 'user', content: '/f:tool-on Read {"file_path":"README.md"}' },
                        { role: 'assistant', content: 'OK: fakellm armed persistent tool `Read`.' },
                        { role: 'user', content: 'call read' },
                        {
                            role: 'assistant',
                            tool_calls: [
                                {
                                    id: 'call_fakellm_1',
                                    type: 'function',
                                    function: { name: 'Read', arguments: '{"file_path":"README.md"}' },
                                },
                            ],
                        },
                        { role: 'tool', tool_call_id: 'call_fakellm_1', content: '' },
                    ],
                    tools: [{ type: 'function', function: { name: 'Read', parameters: { type: 'object' } } }],
                }),
            }),
        )
        const text = await response.text()
        expect(text).toContain('Tool result received:')
        expect(text).not.toContain('"tool_calls"')
    })

    test('/f:tools reports latest advertised tools', async () => {
        const app = createFakeLlmApp()
        const response = await chat(app, '/f:tools', {
            tools: [{ type: 'function', function: { name: 'Bash', parameters: { type: 'object' } } }],
        })
        expect(await response.text()).toContain('Bash')
    })
})

describe('fakellm final integration edge cases', () => {
    test('omitted stream defaults to non-streaming JSON', async () => {
        const app = createFakeLlmApp()
        const response = await app.fetch(
            new Request('http://127.0.0.1:8787/v1/chat/completions', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'fake-llm-fast',
                    messages: [{ role: 'user', content: 'missing stream flag' }],
                }),
            }),
        )
        const body = (await response.json()) as ChatResponseForTest

        expect(response.headers.get('content-type')).toContain('application/json')
        expect(body.choices[0].message.content).toContain('Echo: missing stream flag')
    })

    test('stream false applies to slow text behavior', async () => {
        const app = createFakeLlmApp()
        await chat(app, '/f:err slow')

        const response = await app.fetch(
            new Request('http://127.0.0.1:8787/v1/chat/completions', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'fake-llm-fast',
                    stream: false,
                    messages: [{ role: 'user', content: 'slow json' }],
                }),
            }),
        )
        const body = (await response.json()) as ChatResponseForTest

        expect(response.headers.get('content-type')).toContain('application/json')
        expect(body.choices[0].message.content).toContain('Echo: slow json')
    })

    test('stream false applies to well-formed and malformed tool calls', async () => {
        const app = createFakeLlmApp()

        const toolResponse = await app.fetch(
            new Request('http://127.0.0.1:8787/v1/chat/completions', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'fake-llm-fast',
                    stream: false,
                    messages: [
                        { role: 'user', content: '/f:tool Read {"file_path":"README.md"}' },
                        { role: 'assistant', content: 'OK: fakellm armed one-shot tool `Read`.' },
                        { role: 'user', content: 'call read' },
                    ],
                    tools: [{ type: 'function', function: { name: 'Read', parameters: { type: 'object' } } }],
                }),
            }),
        )
        const toolBody = (await toolResponse.json()) as ToolChatResponseForTest

        expect(toolResponse.headers.get('content-type')).toContain('application/json')
        expect(toolBody.choices[0].message.content).toBeNull()
        expect(toolBody.choices[0].finish_reason).toBe('tool_calls')
        expect(toolBody.choices[0].message.tool_calls[0].id).toBe('call_fakellm_1')
        expect('index' in toolBody.choices[0].message.tool_calls[0]).toBe(false)
        expect(toolBody.choices[0].message.tool_calls[0].function.name).toBe('Read')

        const malformedResponse = await app.fetch(
            new Request('http://127.0.0.1:8787/v1/chat/completions', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'fake-llm-fast',
                    stream: false,
                    messages: [
                        { role: 'user', content: '/f:err tool-call-empty-name' },
                        { role: 'assistant', content: 'OK: fakellm armed behavior `tool-call-empty-name`.' },
                        { role: 'user', content: 'call malformed' },
                    ],
                    tools: [{ type: 'function', function: { name: 'Read', parameters: { type: 'object' } } }],
                }),
            }),
        )
        const malformedBody = (await malformedResponse.json()) as ToolChatResponseForTest

        expect(malformedResponse.headers.get('content-type')).toContain('application/json')
        expect(malformedBody.choices[0].message.content).toBeNull()
        expect(malformedBody.choices[0].finish_reason).toBe('tool_calls')
        expect(malformedBody.choices[0].message.tool_calls[0].id).toBe('call_fakellm_1')
        expect('index' in malformedBody.choices[0].message.tool_calls[0]).toBe(false)
        expect(malformedBody.choices[0].message.tool_calls[0].function.name).toBe('')
    })

    test('old tool results do not turn later user messages into continuations', async () => {
        const app = createFakeLlmApp()

        const response = await app.fetch(
            new Request('http://127.0.0.1:8787/v1/chat/completions', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'fake-llm-fast',
                    stream: true,
                    messages: [
                        { role: 'user', content: '/f:tool-on Read {"file_path":"README.md"}' },
                        { role: 'assistant', content: 'OK: fakellm armed persistent tool `Read`.' },
                        { role: 'user', content: 'call read' },
                        {
                            role: 'assistant',
                            tool_calls: [
                                {
                                    id: 'call_fakellm_1',
                                    type: 'function',
                                    function: { name: 'Read', arguments: '{"file_path":"README.md"}' },
                                },
                            ],
                        },
                        { role: 'tool', tool_call_id: 'call_fakellm_1', content: 'old tool result' },
                        { role: 'user', content: 'new user turn' },
                    ],
                    tools: [{ type: 'function', function: { name: 'Read', parameters: { type: 'object' } } }],
                }),
            }),
        )
        const text = await response.text()

        expect(text).toContain('"tool_calls"')
        expect(text).not.toContain('Tool result received:')
    })

    test('non-array tools payload is treated as no advertised tools', async () => {
        const app = createFakeLlmApp()

        const response = await app.fetch(
            new Request('http://127.0.0.1:8787/v1/chat/completions', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'fake-llm-fast',
                    stream: true,
                    messages: [
                        { role: 'user', content: '/f:tool Read {"file_path":"README.md"}' },
                        { role: 'assistant', content: 'OK: fakellm armed one-shot tool `Read`.' },
                        { role: 'user', content: 'bad tools shape' },
                    ],
                    tools: {},
                }),
            }),
        )
        const text = await response.text()

        expect(response.status).toBe(200)
        expect(text).toContain('tool `Read` is not available')

        const toolsStatus = await chat(app, '/f:tools')
        expect(await toolsStatus.text()).toContain('Latest advertised tools: (none observed yet)')
    })

    test('null JSON body returns an OpenAI-style 400 error', async () => {
        const app = createFakeLlmApp()
        const response = await app.fetch(
            new Request('http://127.0.0.1:8787/v1/chat/completions', {
                method: 'POST',
                body: 'null',
            }),
        )

        expect(response.status).toBe(400)
        expect(await response.text()).toContain('Invalid request body')
    })
})

describe('README', () => {
    test('documents setup and malformed tool-call scenes', async () => {
        const readme = await Bun.file('kits/fakellm/README.md').text()
        expect(readme).toContain('http://127.0.0.1:8787/v1')
        expect(readme).toContain('/f:tool Read {"file_path":"README.md"}')
        expect(readme).toContain('/f:err max-tokens')
        expect(readme).toContain('/f:err empty-final')
        expect(readme).toContain('/f:err turn-budget')
        expect(readme).toContain('/f:err tool-call empty-name 3')
        expect(readme).toContain('sleep for 500ms')
        expect(readme).toContain('stateless')
        expect(readme).toContain('tool-call-empty-id')
        expect(readme).toContain('tool-call-empty-name')
    })
})
