import { ApiRequestError } from './api.ts'
import type { DestinationKind, PayoutStatus } from '../data/types.ts'

/** "+254700000123" -> "+254 ••• ••• 123". Full numbers never appear in summaries. */
export function maskPhone(msisdn: string): string {
  const digits = msisdn.replace(/[^\d+]/g, '')
  if (digits.length < 8) return '•••'
  return `${digits.slice(0, 4)} ••• ••• ${digits.slice(-3)}`
}

export function shortAddress(address: string): string {
  return address.length <= 12 ? address : `${address.slice(0, 4)}…${address.slice(-4)}`
}

export const KIND_LABEL: Record<DestinationKind, string> = {
  mobile_money: 'Mobile money',
  savings: 'Savings wallet',
  shared: 'Shared wallet',
}

export const PAYOUT_LABEL: Record<PayoutStatus, string> = {
  awaiting_distribution: 'Waiting for split',
  quoted: 'Quoted',
  submitted: 'Submitted',
  processing: 'Processing',
  delivered: 'Delivered',
  failed: 'Failed',
  expired: 'Expired',
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Clipboard API can be blocked (no focus, insecure context). Fall back to a selection copy.
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    try {
      return document.execCommand('copy')
    } catch {
      return false
    } finally {
      area.remove()
    }
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiRequestError) {
    if (error.status >= 500) {
      return `The Pesa402 server couldn’t complete this (${error.status} ${error.code}: ${error.message}). Try again later; if it keeps happening, the backend team needs to check it.`
    }
    return `${error.message} (${error.status} ${error.code})`
  }
  if (error instanceof TypeError && /fetch|network/i.test(error.message)) {
    return 'Couldn’t reach the Pesa402 server. Check your connection; the server may also be waking up, so try again in a minute.'
  }
  return error instanceof Error ? error.message : 'Something went wrong. Try again.'
}
