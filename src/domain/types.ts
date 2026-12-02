/** Quien hace la petición, tal como lo inyecta el gateway (X-Organization-Id, X-User-Id, X-Permissions). */
export interface Actor {
  organizationId: string;
  userId: string;
  permissions: string[];
}

/**
 * Estados de una cotización.
 * - `draft`: editable; sin enviar.
 * - `sent`: entregada al cliente; ya no se edita (se revisa: versión nueva).
 * - `accepted` / `rejected`: el cliente decidió.
 * - `expired`: enviada y pasó su fecha de validez sin decisión.
 * - `superseded`: reemplazada por una versión posterior que ya se envió.
 */
export type QuoteStatus = 'draft' | 'sent' | 'accepted' | 'rejected' | 'expired' | 'superseded';

/** Datos del cliente congelados en la cotización: lo que se le prometió a ese nombre, aunque luego cambie su ficha. */
export interface CustomerSnapshot {
  businessName: string;
  tradeName: string | null;
  identification: string | null;
  email: string | null;
  phone: string | null;
}

/** Un impuesto calculado de una línea (snapshot de la tasa del momento). */
export interface LineTax {
  taxRateId: string;
  kind: string;
  /** Porcentaje como texto ("15.00"), igual que lo guarda billing. */
  rate: string;
  baseCents: number;
  amountCents: number;
}

export interface QuoteLine {
  id: string;
  position: number;
  productId: string;
  productName: string;
  sku: string | null;
  description: string;
  /** Cantidad como número; se guarda DECIMAL(18,6). */
  quantity: number;
  /** Precio unitario tal como lo escribió la persona (con IVA si el producto lo incluye), en centavos. */
  enteredUnitPriceCents: number;
  /** Descuento de la línea tal como lo escribió la persona, en centavos. */
  enteredDiscountCents: number;
  priceIncludesTax: boolean;
  /** Importes SIN impuestos, calculados igual que billing (ver domain/pricing.ts). */
  unitPriceCents: number;
  discountCents: number;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  taxes: LineTax[];
}

export interface TaxTotal {
  kind: string;
  rate: string;
  baseCents: number;
  amountCents: number;
}

export interface Quote {
  id: string;
  organizationId: string;
  /** `COT-AAAA-NNNNNN`; todas las versiones de una cotización comparten número. */
  number: string;
  version: number;
  /** La versión 1 de la cotización (raíz de la cadena de versiones). */
  rootQuoteId: string;
  /** Versión de la que salió esta (null en la 1). */
  previousQuoteId: string | null;
  status: QuoteStatus;
  customerId: string | null;
  customer: CustomerSnapshot | null;
  /** Sin cliente del catálogo: un prospecto al que todavía no se le crea ficha. */
  prospectName: string | null;
  prospectEmail: string | null;
  establishmentId: string | null;
  issueDate: string; // YYYY-MM-DD
  validUntil: string; // YYYY-MM-DD
  currency: string;
  countryCode: string;
  notes: string | null;
  terms: string | null;
  lines: QuoteLine[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  taxTotals: TaxTotal[];
  createdBy: string;
  sentAt: Date | null;
  sentBy: string | null;
  decidedAt: Date | null;
  decidedBy: string | null;
  decisionReason: string | null;
  /** Control de concurrencia optimista: sube en cada escritura. */
  rowVersion: number;
  createdAt: Date;
  updatedAt: Date;
}
