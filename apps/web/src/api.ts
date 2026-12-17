import { AccessClient, WebSocketTransport } from '@inkbridge/client-sdk'

export interface ClientConfig {
  protocolVersion: number
  authToken: string
  wsPath: string
}

export async function fetchClientConfig(): Promise<ClientConfig> {
  const response = await fetch('/client-config.json', { cache: 'no-store' })
  if (!response.ok) {
    throw new Error(
      `无法获取 Host 连接配置（HTTP ${response.status}）。请通过 Inkbridge Host 提供的地址打开本页面。`,
    )
  }
  const data = (await response.json()) as Partial<ClientConfig>
  if (
    typeof data.protocolVersion !== 'number' ||
    typeof data.authToken !== 'string' ||
    typeof data.wsPath !== 'string'
  ) {
    throw new Error('Host 连接配置格式无效')
  }
  return { protocolVersion: data.protocolVersion, authToken: data.authToken, wsPath: data.wsPath }
}

export function createHostClient(config: ClientConfig): AccessClient {
  const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws'
  const url = `${scheme}://${window.location.host}${config.wsPath}`
  return new AccessClient({
    transport: new WebSocketTransport(url),
    authToken: config.authToken,
    clientInfo: { name: 'inkbridge-web', version: '0.0.0' },
    autoReconnect: true,
  })
}
