export function latestUserMessageText(messages: Array<{ role?: string; content?: unknown }>): string {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index]
        if (message.role === 'user') return contentToText(message.content)
    }
    return ''
}

export function latestUserMessageIndex(messages: Array<{ role?: string }>): number {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        if (messages[index].role === 'user') return index
    }
    return -1
}

export function latestToolResultText(messages: Array<{ role?: string; content?: unknown }>): string | null {
    const message = messages[messages.length - 1]
    return message?.role === 'tool' ? contentToText(message.content) : null
}

export function contentToText(content: unknown): string {
    if (typeof content === 'string') return content
    if (Array.isArray(content)) {
        return content
            .map((part) => {
                if (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string') return part.text
                return ''
            })
            .join('')
    }
    return ''
}

export function advertisedToolNames(tools: unknown[]): string[] {
    return tools
        .map((tool) => {
            if (!tool || typeof tool !== 'object') return ''
            const fn = (tool as { function?: { name?: unknown } }).function
            return typeof fn?.name === 'string' ? fn.name : ''
        })
        .filter((name) => name.length > 0)
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}
