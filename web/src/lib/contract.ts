// Shared API contract. Types only: never import the zod values from api/ into the web bundle.
export type {
  ApiError,
  CreateDestinationRequest,
  CreateInvoiceRequest,
  DestinationResponse,
  InvoiceResponse,
  PrepareRuleRequest,
  PrepareRuleResponse,
  PrivateReceiptResponse,
  PublicReceiptResponse,
  ReceiptResponse,
  VerifyResponse,
} from '../../../api/src/contract.ts'
