import { useSyncExternalStore } from 'react'

// Minimal history router: seven screens do not need a routing library.
const NAV_EVENT = 'pesa402:navigate'

function subscribe(onChange: () => void): () => void {
  window.addEventListener('popstate', onChange)
  window.addEventListener(NAV_EVENT, onChange)
  return () => {
    window.removeEventListener('popstate', onChange)
    window.removeEventListener(NAV_EVENT, onChange)
  }
}

export function usePath(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname)
}

export function navigate(path: string, options: { replace?: boolean } = {}): void {
  if (path === window.location.pathname) return
  if (options.replace) window.history.replaceState(null, '', path)
  else window.history.pushState(null, '', path)
  window.dispatchEvent(new Event(NAV_EVENT))
  window.scrollTo(0, 0)
}

export type Route =
  | { name: 'checkout'; handle: string; invoiceId: string }
  | { name: 'receipt'; invoiceId: string }
  | { name: 'invoiceDetail'; invoiceId: string }
  | { name: 'recipient' }

export function matchRoute(path: string): Route {
  const checkout = /^\/pay\/(?:@|%40)([^/]+)\/([^/]+)\/?$/.exec(path)
  if (checkout) {
    return { name: 'checkout', handle: decodeURIComponent(checkout[1]), invoiceId: checkout[2] }
  }
  const receipt = /^\/receipt\/([^/]+)\/?$/.exec(path)
  if (receipt) return { name: 'receipt', invoiceId: receipt[1] }
  const detail = /^\/invoices\/([^/]+)\/?$/.exec(path)
  if (detail) return { name: 'invoiceDetail', invoiceId: detail[1] }
  return { name: 'recipient' }
}

export const checkoutPath = (handle: string, invoiceId: string) => `/pay/@${handle}/${invoiceId}`
export const invoiceDetailPath = (invoiceId: string) => `/invoices/${invoiceId}`
export const receiptPath = (invoiceId: string) => `/receipt/${invoiceId}`
