import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from '../components/Link.tsx'
import { ProviderCards } from '../components/ProviderCards.tsx'
import { Loading, Notice } from '../components/Shell.tsx'
import { api } from '../data/index.ts'
import { fakeBase58 } from '../data/mockApi.ts'
import type { MobileMoneyProvider } from '../data/mobileMoney.ts'
import type { Destination, DestinationKind } from '../data/types.ts'
import { KIND_LABEL, errorMessage, shortAddress } from '../lib/format.ts'

const KINDS: { kind: DestinationKind; blurb: string }[] = [
  { kind: 'mobile_money', blurb: 'Paid out to a phone number' },
  { kind: 'savings', blurb: 'Stays as USDC in your own wallet' },
  { kind: 'shared', blurb: 'A wallet you share, e.g. family or a chama' },
]

const PHONE_PATTERN = /^\+\d{9,15}$/ // contract: payoutMsisdn
const ADDRESS_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/ // contract: Base58

export function DestinationSummary({ destination }: { destination: Destination }) {
  return (
    <div className="dest">
      <span className="dest-icon" data-kind={destination.kind} aria-hidden="true" />
      <span className="dest-text">
        <span className="dest-label">{destination.label}</span>
        <span className="dest-detail">
          {KIND_LABEL[destination.kind]} ·{' '}
          {destination.kind === 'mobile_money'
            ? (destination.payoutHint ?? 'phone hidden')
            : shortAddress(destination.walletAddress ?? destination.tokenAccount)}
        </span>
      </span>
    </div>
  )
}

export function Destinations() {
  const [destinations, setDestinations] = useState<Destination[] | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [kind, setKind] = useState<DestinationKind>('mobile_money')
  const [label, setLabel] = useState('')
  const [phone, setPhone] = useState('')
  const [provider, setProvider] = useState<MobileMoneyProvider | null>(null)
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .listDestinations()
      .then((list) => {
        if (!cancelled) setDestinations(list)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err))
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (destinations === null) return error ? <Notice tone="error">{error}</Notice> : <Loading />

  const hasAny = destinations.length > 0
  const showForm = formOpen || !hasAny
  const isMobile = kind === 'mobile_money'
  const cleanPhone = phone.replace(/[\s-]/g, '')
  const labelOk = label.trim().length >= 1 && label.trim().length <= 60
  const targetOk = isMobile ? PHONE_PATTERN.test(cleanPhone) : ADDRESS_PATTERN.test(address.trim())
  const canAdd = labelOk && targetOk && !busy

  // Prefill the name from the chosen network, but never overwrite a name the user typed.
  const chooseProvider = (next: MobileMoneyProvider) => {
    if (label.trim() === '' || label === provider?.defaultLabel) setLabel(next.defaultLabel)
    setProvider(next)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!canAdd) return
    setBusy(true)
    setError(null)
    try {
      const created = await api.createDestination({
        kind,
        label: label.trim(),
        // POST /destinations: mobile money sends only the phone number (USDC settles to the
        // recipient's own login wallet first); savings and shared send their wallet address.
        ...(isMobile ? { payoutMsisdn: cleanPhone } : { walletAddress: address.trim() }),
      })
      setDestinations([...destinations, created])
      setLabel('')
      setPhone('')
      setAddress('')
      setProvider(null)
      setFormOpen(false)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <p className="eyebrow">Step 2 of 4</p>
      <h1>Where should money go?</h1>
      <p className="lede">Add the places you want to receive into. You'll set the split next.</p>

      {hasAny && (
        <ul className="list">
          {destinations.map((destination) => (
            <li key={destination.id} className="list-row">
              <DestinationSummary destination={destination} />
            </li>
          ))}
        </ul>
      )}

      {showForm ? (
        <form className="card" onSubmit={submit} noValidate>
          <p className="card-label">{hasAny ? 'Add another destination' : 'Add your first destination'}</p>

          <div className="segmented" role="radiogroup" aria-label="Destination type">
            {KINDS.map((option) => (
              <label key={option.kind} className="segment">
                <input
                  type="radio"
                  name="destination-kind"
                  value={option.kind}
                  checked={kind === option.kind}
                  onChange={() => setKind(option.kind)}
                />
                <span>{KIND_LABEL[option.kind]}</span>
              </label>
            ))}
          </div>
          <p className="hint">{KINDS.find((option) => option.kind === kind)?.blurb}</p>

          {isMobile && <ProviderCards value={provider?.id ?? null} onChange={chooseProvider} />}

          <label className="field">
            <span className="field-label">Name</span>
            <input
              className="input"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder={isMobile ? 'M-Pesa' : kind === 'savings' ? 'Savings' : 'Family wallet'}
              maxLength={60}
            />
          </label>

          {isMobile ? (
            <label className="field">
              <span className="field-label">Phone number</span>
              <input
                className="input"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                placeholder="+254 700 000 000"
                inputMode="tel"
                autoComplete="off"
              />
              <span className="hint">
                With country code. Use a made-up number in the demo. It is masked everywhere after
                you save.
              </span>
            </label>
          ) : (
            <label className="field">
              <span className="field-label">Wallet address</span>
              <input
                className="input input-mono"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                placeholder="Solana address"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
              />
              <span className="hint">
                <button type="button" className="link-button" onClick={() => setAddress(fakeBase58())}>
                  Use a demo address
                </button>
              </span>
            </label>
          )}

          {error && <Notice tone="error">{error}</Notice>}

          <button
            type="submit"
            className={hasAny ? 'btn btn-secondary' : 'btn btn-primary'}
            disabled={!canAdd}
          >
            {busy ? 'Adding…' : 'Add destination'}
          </button>
          {hasAny && (
            <button type="button" className="btn btn-ghost" onClick={() => setFormOpen(false)}>
              Cancel
            </button>
          )}
        </form>
      ) : (
        <button type="button" className="btn btn-secondary" onClick={() => setFormOpen(true)}>
          Add another destination
        </button>
      )}

      {hasAny && !showForm && (
        <Link href="/rule" className="btn btn-primary">
          Continue to split rule
        </Link>
      )}
    </>
  )
}
