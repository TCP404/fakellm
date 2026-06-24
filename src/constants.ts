import type { ToolCallSpec } from './state'

export const DEFAULT_RECOVERY_TOOL = {
    name: 'Read',
    arguments: { file_path: 'README.md' },
} satisfies ToolCallSpec

export const MAX_TOKENS_PARTIAL_TEXT = 'fakellm partial response before max_tokens\n'
export const MALFORMED_TOOL_DELAY_MS = 500
export const REQUEST_BODY_LOG_LIMIT = 1000
