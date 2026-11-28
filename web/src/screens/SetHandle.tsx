import { useState } from 'react'
import type { FormEvent } from 'react'
import { Notice } from '../components/Shell.tsx'
import { api } from '../data/index.ts'
import type { Session } from '../data/types.ts'
import { errorMessage } from '../lib/format.ts'
import { navigate } from '../router.ts'

const HANDLE_PATTERN = /^[a-z0-9_]{3,24}$/ // contract: Handle

export function SetHandle({ session }: { session: Session }) {
  const [handle, setHandle] = useState(session.recipient.handle ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const valid = HANDLE_PATTERN.test(handle)
  const host = window.location.host

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!valid) return
    setBusy(true)
    setError(null)
    try {
      await api.setHandle(handle)
      navigate('/destinations')
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <p className="eyebrow">Step 1 of 4</p>
      <h1>Pick your handle</h1>
      <p className="lede">This is the name clients see when they pay you.</p>

      <label className="field">
        <span className="field-label">Handle</span>
        <span className="input-group">
          <span className="input-affix">@</span>
          <input
            className="input"
            value={handle}
            onChange={(event) => {
              setHandle(event.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24))
              setError(null)
            }}
            placeholder="amina"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoFocus
          />
        </span>
        <span className="hint">3 to 24 characters: lowercase letters, numbers, underscore.</span>
      </label>

      <div className="card card-tint">
        <p className="card-label">Your payment link</p>
        <p className="link-preview">
          {host}/pay/<strong>@{handle || 'your_handle'}</strong>/<span className="muted">invoice</span>
        </p>
        <p className="hint">Each invoice gets its own link that starts like this.</p>
      </div>

      {error && <Notice tone="error">{error}</Notice>}

      <button type="submit" className="btn btn-primary" disabled={!valid || busy}>
        {busy ? 'Saving…' : valid ? `Claim @${handle}` : 'Claim handle'}
      </button>
    </form>
  )
}
