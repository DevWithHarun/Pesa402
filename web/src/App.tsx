import { useEffect, useState } from 'react'
import { login } from './auth/login.ts'
import { Loading, Notice, RecipientShell } from './components/Shell.tsx'
import type { Step } from './components/Shell.tsx'
import { api } from './data/index.ts'
import { errorMessage } from './lib/format.ts'
import type { Session } from './data/types.ts'
import { invoiceDetailPath, matchRoute, navigate, usePath } from './router.ts'
import type { Route } from './router.ts'
import { Checkout } from './screens/Checkout.tsx'
import { Destinations } from './screens/Destinations.tsx'
import { Invoice } from './screens/Invoice.tsx'
import { InvoiceDetail } from './screens/InvoiceDetail.tsx'
import { Receipt } from './screens/Receipt.tsx'
import { RuleEditor } from './screens/RuleEditor.tsx'
import { SetHandle } from './screens/SetHandle.tsx'
import { SignIn } from './screens/SignIn.tsx'

const STEPS: readonly Step[] = [
  { path: '/handle', label: 'Handle' },
  { path: '/destinations', label: 'Destinations' },
  { path: '/rule', label: 'Split' },
  { path: '/invoice', label: 'Invoice' },
]
const LAST_STEP = STEPS.length - 1

interface Progress {
  path: string
  session: Session | null
  /** Index of the furthest step the recipient may open. */
  allowedIndex: number
}

async function loadProgress(path: string): Promise<Progress> {
  const session = await api.getSession()
  if (!session) return { path, session, allowedIndex: -1 }
  const [destinations, rule] = await Promise.all([api.listDestinations(), api.getCurrentRule()])
  let allowedIndex = LAST_STEP
  if (!session.recipient.handle) allowedIndex = 0
  else if (destinations.length === 0) allowedIndex = 1
  else if (!rule) allowedIndex = 2
  return { path, session, allowedIndex }
}

/** Where this path should actually land given how far setup has got. */
function resolvePath(path: string, route: Route, progress: Progress): string {
  if (!progress.session) return '/'
  const furthest = STEPS[progress.allowedIndex].path
  if (route.name === 'invoiceDetail') return progress.allowedIndex === LAST_STEP ? path : furthest
  const requested = STEPS.findIndex((step) => step.path === path)
  if (requested < 0 || requested > progress.allowedIndex) return furthest
  return path
}

/** Everything behind sign-in. Recipient data is only ever loaded from here down. */
function RecipientApp({ path, route }: { path: string; route: Route }) {
  const [progress, setProgress] = useState<Progress | null>(null)
  const [loadError, setLoadError] = useState<{ path: string; message: string } | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    loadProgress(path)
      .then((next) => {
        if (!cancelled) {
          setLoadError(null)
          setProgress(next)
        }
      })
      .catch((err: unknown) => {
        // A failed request is shown, never replaced with sample data.
        if (!cancelled) setLoadError({ path, message: errorMessage(err) })
      })
    return () => {
      cancelled = true
    }
  }, [path, attempt])

  const ready = progress !== null && progress.path === path
  const target = ready ? resolvePath(path, route, progress) : null

  useEffect(() => {
    if (target !== null && target !== path) navigate(target, { replace: true })
  }, [target, path])

  if (loadError && loadError.path === path) {
    return (
      <div className="page">
        <main className="content">
          <h1>Couldn’t reach Pesa402</h1>
          <Notice tone="error">{loadError.message}</Notice>
          <button type="button" className="btn btn-primary" onClick={() => {
              setLoadError(null)
              setAttempt((n) => n + 1)
            }}>
            Try again
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={async () => {
              await api.signOut()
              navigate('/', { replace: true })
              setAttempt((n) => n + 1)
            }}
          >
            Sign out
          </button>
        </main>
      </div>
    )
  }

  if (!ready || target !== path) return <Loading />

  const { session, allowedIndex } = progress
  if (!session) return <SignIn login={login} />

  const reset = async () => {
    await api.signOut()
    setProgress({ path, session: null, allowedIndex: -1 })
    navigate('/', { replace: true })
  }

  const isDetail = route.name === 'invoiceDetail'
  return (
    <RecipientShell
      steps={STEPS}
      currentIndex={isDetail ? LAST_STEP : STEPS.findIndex((step) => step.path === path)}
      allowedIndex={allowedIndex}
      handle={session.recipient.handle}
      wide={path === '/rule' || isDetail}
      onReset={reset}
    >
      {path === '/handle' && <SetHandle session={session} />}
      {path === '/destinations' && <Destinations />}
      {path === '/rule' && <RuleEditor />}
      {path === '/invoice' && <Invoice session={session} />}
      {isDetail && <InvoiceDetail key={route.invoiceId} invoiceId={route.invoiceId} />}
    </RecipientShell>
  )
}

/**
 * Public receipt route. The public screen gets no recipient data; if the viewer happens to be
 * the signed-in owner, it only receives a link to the authenticated breakdown.
 */
function ReceiptRoute({ invoiceId }: { invoiceId: string }) {
  const [ownerHref, setOwnerHref] = useState<string | undefined>(undefined)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const session = await api.getSession()
      if (!session) return
      const mine = (await api.listInvoices()).some((invoice) => invoice.id === invoiceId)
      if (!cancelled && mine) setOwnerHref(invoiceDetailPath(invoiceId))
    })().catch(() => {
      // Not signed in or not the owner: the public receipt stands on its own.
    })
    return () => {
      cancelled = true
    }
  }, [invoiceId])

  return <Receipt invoiceId={invoiceId} ownerHref={ownerHref} />
}

function App() {
  const path = usePath()
  const route = matchRoute(path)
  if (route.name === 'checkout') {
    return <Checkout key={path} handle={route.handle} invoiceId={route.invoiceId} />
  }
  if (route.name === 'receipt') return <ReceiptRoute key={path} invoiceId={route.invoiceId} />
  return <RecipientApp path={path} route={route} />
}

export default App
