# Fake LLM Provider

`fakellm` is a local OpenAI-compatible fake LLM provider for testing AionUi and aionrs provider behavior.

## Run

```bash
bun kits/fakellm/server.ts
```

Default URL:

```text
http://127.0.0.1:8787/v1
```

Override host or port:

```bash
FAKELLM_HOST=127.0.0.1 FAKELLM_PORT=8788 bun kits/fakellm/server.ts
```

## AionUi Provider Config

```text
Provider type: Custom / OpenAI compatible
Base URL: http://127.0.0.1:8787/v1
API Key: fake
Model: fake-llm-fast
```

`GET /v1/models` returns:

- `fake-llm-fast`
- `fake-llm-slow`

## Commands

Send commands as normal chat messages:

```text
/f:err provider-rate-limited
/f:err max-tokens
/f:err empty-final
/f:err turn-budget
/f:err
/f:errs
/f:reset
```

Finalization edge-case scenes:

- `/f:err max-tokens` returns a partial assistant response with OpenAI `finish_reason:"length"`. If the next request is the aionrs max-token finalization prompt, it displays that prompt in a fenced block prefixed by `received from agent:`.
- `/f:err empty-final` returns `finish_reason:"stop"` with no visible assistant text. If the next request is the aionrs empty-final nudge prompt, it displays that prompt in a fenced block prefixed by `received from agent:`.
- `/f:err turn-budget` keeps returning `Read {"file_path":"README.md"}` tool calls until aionrs sends the turn-budget finalization prompt, which `fakellm` displays in a fenced block prefixed by `received from agent:`.

Tool commands:

```text
/f:tool Read {"file_path":"README.md"}
/f:tool-on Read {"file_path":"README.md"}
/f:tool-off
/f:tools
```

Malformed tool-call scenes:

```text
/f:err tool-call empty-id
/f:err tool-call empty-name
/f:err tool-call empty-name 3
```

`/f:err tool-call <variant>` keeps returning malformed tool calls until `/f:reset`.

`/f:err tool-call <variant> <n>` returns `n` malformed tool calls, then returns a valid `Read {"file_path":"README.md"}` tool call once, then resets to `normal`.

Supported variants:

- `empty-id`: omits `tool_calls[0].id` while keeping the tool name and arguments valid.
- `empty-name`: sets `tool_calls[0].function.name` to an empty string while keeping the tool call id and arguments valid.

Malformed tool-call responses and the recovery valid tool-call response sleep for 500ms before returning. The older `/f:err tool-call-empty-id` and `/f:err tool-call-empty-name` commands remain supported as persistent malformed scenes.

## State Model

`fakellm` is stateless like an OpenAI-compatible chat-completions provider. It does not keep a server-side conversation state. Every `/v1/chat/completions` response is derived from the current request's `messages` and `tools`.

Derived behaviors:

- `normal`
- `provider-error(scene)`
- `slow`
- `hang`
- `max-tokens`
- `empty-final`
- `turn-budget`
- `tool-once(spec)`
- `tool-on(spec)`
- `malformed-tool(empty-id|empty-name, persistent|remaining=n)`

The latest state-changing command in `messages` determines the active behavior. `/f:reset` and `/f:tool-off` return that conversation history to `normal`. Separate AionUi conversations do not affect each other as long as their `messages` histories are separate.

For bounded malformed tool calls, `fakellm` counts malformed assistant tool calls after the command. It also recognizes the aionrs downgrade text for malformed tool calls, so `/f:err tool-call empty-name 3` can progress even when aionrs sanitizes the bad tool call before sending history back to the provider.

For finalization scenes, `fakellm` recognizes the aionrs control prompts added after `MaxTokens`, empty-final, and turn-budget provider turns. This lets aionrs verify that those non-final turns are retried with tools disabled instead of being returned as normal completion.
