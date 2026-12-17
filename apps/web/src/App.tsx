import { UI_SKELETON_INFO } from '@inkbridge/ui'

export function App() {
  return (
    <main className="shell">
      <h1>Inkbridge</h1>
      <p>M1 Inc 0 skeleton — no product features are implemented yet.</p>
      <dl className="facts">
        <dt>UI package</dt>
        <dd>{UI_SKELETON_INFO.uiPackage}</dd>
        <dt>Client SDK</dt>
        <dd>{UI_SKELETON_INFO.clientSdkPackage}</dd>
        <dt>Protocol version</dt>
        <dd>{UI_SKELETON_INFO.protocolVersion}</dd>
      </dl>
    </main>
  )
}
