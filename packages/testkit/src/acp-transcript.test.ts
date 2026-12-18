import { describe, expect, it } from 'vitest'
import {
  ACP_TRANSCRIPT_FORMAT,
  ACP_TRANSCRIPT_VERSION,
  parseAcpTranscript,
  serializeAcpTranscript,
  summarizeAcpTranscript,
} from './acp-transcript.js'

describe('ACP transcript format', () => {
  it('round-trips meta and frames and rejects malformed input', () => {
    const transcript = {
      meta: {
        type: 'meta' as const,
        format: ACP_TRANSCRIPT_FORMAT,
        version: ACP_TRANSCRIPT_VERSION,
        recordedAt: '2026-12-18T00:00:00.000Z',
        agent: 'test-agent',
      },
      frames: [
        {
          type: 'frame' as const,
          dir: 'client->agent' as const,
          ts: 1,
          message: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
        },
        {
          type: 'frame' as const,
          dir: 'agent->client' as const,
          ts: 2,
          message: { jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } },
        },
      ],
    }
    const parsed = parseAcpTranscript(serializeAcpTranscript(transcript))
    expect(parsed.meta).toMatchObject({ agent: 'test-agent', version: 1 })
    expect(parsed.frames).toHaveLength(2)
    expect(parsed.frames[0]?.dir).toBe('client->agent')

    expect(() => parseAcpTranscript('{not-json')).toThrow(/Invalid ACP transcript JSON/)
    expect(() =>
      parseAcpTranscript(
        JSON.stringify({ type: 'meta', format: 'other', version: 1, recordedAt: '' }),
      ),
    ).toThrow(/Unsupported ACP transcript format/)
    expect(() =>
      parseAcpTranscript(JSON.stringify({ type: 'frame', dir: 'sideways', message: {} })),
    ).toThrow(/unknown dir/)
  })

  it('summarizes client/agent requests, notifications and responses', () => {
    const frames = parseAcpTranscript(
      [
        JSON.stringify({
          type: 'frame',
          dir: 'client->agent',
          message: { jsonrpc: '2.0', id: 1, method: 'initialize' },
        }),
        JSON.stringify({
          type: 'frame',
          dir: 'agent->client',
          message: { jsonrpc: '2.0', id: 1, result: {} },
        }),
        JSON.stringify({
          type: 'frame',
          dir: 'client->agent',
          message: { jsonrpc: '2.0', id: 2, method: 'session/prompt' },
        }),
        JSON.stringify({
          type: 'frame',
          dir: 'agent->client',
          message: { jsonrpc: '2.0', method: 'session/update', params: {} },
        }),
        JSON.stringify({
          type: 'frame',
          dir: 'agent->client',
          message: { jsonrpc: '2.0', id: 'r1', method: 'session/request_permission' },
        }),
        JSON.stringify({
          type: 'frame',
          dir: 'client->agent',
          message: { jsonrpc: '2.0', id: 'r1', result: {} },
        }),
        JSON.stringify({
          type: 'frame',
          dir: 'client->agent',
          message: { jsonrpc: '2.0', method: 'session/cancel' },
        }),
      ].join('\n'),
    ).frames
    expect(summarizeAcpTranscript(frames)).toEqual({
      clientRequests: 2,
      clientNotifications: 1,
      clientResponses: 1,
      agentRequests: 1,
      agentNotifications: 1,
      agentResponses: 1,
      methods: ['initialize', 'session/prompt'],
    })
  })
})
