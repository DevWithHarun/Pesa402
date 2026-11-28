import { useEffect, useState } from 'react'
import { login } from './auth/login.ts'
import { Loading, RecipientShell } from './components/Shell.tsx'
import type { Step } from './components/Shell.tsx'
import { api } from './data/index.ts'
import type { Session } from './data/types.ts'
import { matchRoute, navigate, usePath } from './router.ts'
import { Checkout } from './screens/Checkout.tsx'
import { Destinations } from './screens/Destinations.tsx'
import { Invoice } from './screens/Invoice.tsx'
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
  let allowedIndex = 3
  if (!session.recipient.handle) allowedIndex = 0
  else if (destinations.length === 0) allowedIndex = 1
  else if (!rule) allowedIndex = 2
  return { path, session, allowedIndex }
}

/** Where this path should actually land given how far setup has got. */
function resolvePath(path: string, progress: Progress): string {
  if (!progress.session) return '/'
  const requested = STEPS.findIndex((step) => step.path === path)
  if (requested < 0 || requested > progress.allowedIndex) return STEPS[progress.allowedIndex].path
  return path
}

function RecipientApp({ path }: { path: string }) {
  const [progress, setProgress] = useState<Progress | null>(null)

  useEffect(() => {
    let cancelled = false
    void loadProgress(path).then((next) => {
      if (!cancelled) setProgress(next)
    })
    return () => {
      cancelled = true
    }
  }, [path])

  const ready = progress !== null && progress.path === path
  const target = ready ? resolvePath(path, progress) : null

  useEffect(() => {
    if (target !== null && target !== path) navigate(target, { replace: true })
  }, [target, path])

  if (!ready || target !== path) return <Loading />

  const { session, allowedIndex } = progress
  if (!session) return <SignIn login={login} />

  const reset = async () => {
    await api.signOut()
    setProgress({ path, session: null, allowedIndex: -1 })
    navigate('/', { replace: true })
  }

  return (
    <RecipientShell
      steps={STEPS}
      currentIndex={STEPS.findIndex((step) => step.path === path)}
      allowedIndex={allowedIndex}
      handle={session.recipient.handle}
      demo={session.mode === 'demo'}
      onReset={reset}
    >
      {path === '/handle' && <SetHandle session={session} />}
      {path === '/destinations' && <Destinations />}
      {path === '/rule' && <RuleEditor />}
      {path === '/invoice' && <Invoice session={session} />}
    </RecipientShell>
  )
}

function App() {
  const path = usePath()
  const route = matchRoute(path)
  if (route.name === 'checkout') {
    return <Checkout key={path} handle={route.handle} invoiceId={route.invoiceId} />
  }
  if (route.name === 'receipt') return <Receipt key={path} invoiceId={route.invoiceId} />
  return <RecipientApp path={path} />
}

export default App
