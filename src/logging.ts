import { REQUEST_BODY_LOG_LIMIT } from './constants'
import type { RequestLogger } from './types'

export interface RequestLogMetadata {
    model?: string
    stream?: boolean
    body?: string
}

export function logRequest(
    logger: RequestLogger | undefined,
    method: string,
    path: string,
    status: number,
    elapsedMs: number,
    metadata: RequestLogMetadata,
): void {
    if (!logger) return
    const fields = [
        `[fakellm] ${new Date().toISOString()}`,
        method,
        path,
        String(status),
        `${Math.round(elapsedMs)}ms`,
    ]
    if (metadata.model) fields.push(`model=${metadata.model}`)
    if (metadata.stream !== undefined) fields.push(`stream=${metadata.stream}`)
    if (metadata.body !== undefined) fields.push(`body=${metadata.body}`)
    logger(fields.join(' '))
}

export function compactBodyForLog(body: string): string {
    const compact = body.replace(/\s+/g, ' ').trim()
    if (compact.length <= REQUEST_BODY_LOG_LIMIT) return compact
    return `${compact.slice(0, REQUEST_BODY_LOG_LIMIT)}...<truncated>`
}
