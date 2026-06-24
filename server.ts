#!/usr/bin/env bun

import { createFakeLlmApp } from './src/app'

const host = process.env.FAKELLM_HOST || '127.0.0.1'
const port = Number(process.env.FAKELLM_PORT || '8787')
const app = createFakeLlmApp({ logger: console.log })

Bun.serve({
    hostname: host,
    port,
    fetch: app.fetch,
})

console.log(`fakellm listening on http://${host}:${port}/v1`)
