import { createHash } from 'node:crypto';
import { mockCredit } from '../chain/mock.js';

export interface PaymentRequirements {
  scheme: 'exact';
  network: string;
  maxAmountRequired: string;
  resource: string;
  description: string;
  mimeType: string;
  payTo: string;
  maxTimeoutSeconds: number;
  asset: string;
  extra?: Record<string, unknown>;
}

export interface Facilitator {
  name: string;
  verify(req: PaymentRequirements, header: string): Promise<{ isValid: boolean; payer?: string; reason?: string }>;
  settle(req: PaymentRequirements, header: string): Promise<{ success: boolean; transaction?: string; payer?: string; error?: string }>;
}

function parse(header: string): any | null {
  try { return JSON.parse(Buffer.from(header, 'base64').toString('utf8')); } catch { return null; }
}

// MOCK: accepts a fake payment and credits the fake vault. Replace with the real facilitator client.
class MockFacilitator implements Facilitator {
  name = 'mock';

  async verify(req: PaymentRequirements, header: string) {
    const p = parse(header);
    if (!p?.payload?.mock) return { isValid: false, reason: 'Unreadable payment header' };
    if (p.network !== req.network) return { isValid: false, reason: 'Wrong network' };
    if (p.payload.payTo !== req.payTo) return { isValid: false, reason: 'Wrong pay-to account' };
    if (!/^\d+$/.test(String(p.payload.amountBase))) return { isValid: false, reason: 'Bad amount' };
    if (BigInt(p.payload.amountBase) < BigInt(req.maxAmountRequired)) return { isValid: false, reason: 'Amount too low' };
    return { isValid: true, payer: String(p.payload.payer ?? '') };
  }

  async settle(req: PaymentRequirements, header: string) {
    const p = parse(header);
    await mockCredit(String(req.extra?.vaultAta), BigInt(p.payload.amountBase));
    return {
      success: true,
      payer: String(p.payload.payer ?? ''),
      transaction: 'mock_pay_' + createHash('sha256').update(header).digest('hex').slice(0, 16),
    };
  }
}

// Swap this one line for the real facilitator when it is ready.
export const facilitator: Facilitator = new MockFacilitator();
