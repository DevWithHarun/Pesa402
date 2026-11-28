import { useState } from 'react'
import { copyText } from '../lib/format.ts'

/** A transaction signature shown in full (wrapped, never clipped) with a copy control. */
export function Signature({ value, simulated }: { value: string; simulated: boolean }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="sig">
      <div className="sig-head">
        <span className="sig-title">Transaction signature</span>
        {simulated && <span className="chip chip-sim">Simulated</span>}
      </div>
      <code className="sig-value">{value}</code>
      <button
        type="button"
        className="link-button"
        onClick={async () => setCopied(await copyText(value))}
      >
        {copied ? 'Copied' : 'Copy signature'}
      </button>
      {simulated && (
        <p className="hint">Not a real on-chain transaction. It won't appear in an explorer.</p>
      )}
    </div>
  )
}
