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

// ── Pedidos (entregable 2) ───────────────────────────────────────────────────

/**
 * Estados de un pedido.
 * - `draft`: editable; no aparta stock ni cuenta contra el cupo.
 * - `confirmed`: comprometido con el cliente: stock apartado (si hay kardex) y suma al cupo de crédito hasta facturarse.
 * - `cancelled`: anulado; libera lo apartado y deja de contar contra el cupo.
 * - `closed`: terminado (entregado y facturado, o lo pendiente ya no se entrega); libera lo que quede apartado.
 */
export type OrderStatus = 'draft' | 'confirmed' | 'cancelled' | 'closed';

/** Una línea del pedido: el mismo cálculo que la cotización y la factura, más lo que inventario apartó al confirmar. */
export interface OrderLine extends QuoteLine {
  /** Unidades apartadas en inventario al confirmar. 0 si el producto no lleva stock o el pedido no reservó. */
  quantityReserved: number;
}

/**
 * Lo que se miró del crédito al confirmar, congelado en el pedido: con qué cupo, saldo y comprometido se decidió. Si después cambia el
 * cupo, el pedido sigue diciendo por qué se aceptó.
 */
export interface CreditCheck {
  /**
   * - `checked`: hay cupo y se comparó.
   * - `no_module`: la organización no tiene cuentas por cobrar (`finance.accounts_receivable_payable`): no hay cartera que sumar.
   * - `no_limit`: el cliente no tiene cupo configurado en tesorería.
   */
  result: 'checked' | 'no_module' | 'no_limit';
  limitCents: number | null;
  /** Saldo pendiente del cliente en cartera (tesorería, neto de anticipos). */
  balanceCents: number;
  /** Otros pedidos confirmados del cliente que todavía no se facturan. */
  committedCents: number;
  orderCents: number;
  /** balance + comprometido + este pedido. */
  exposureCents: number;
  exceeded: boolean;
  checkedAt: string;
}

/**
 * Lo que pasó con el stock al confirmar.
 * - `reserved`: inventario apartó los bienes con control de stock.
 * - `not_tracked`: nada que apartar (solo servicios o bienes sin control de stock).
 * - `inventory_off`: la organización no lleva kardex; no se apartó nada.
 */
export interface OrderStockInfo {
  status: 'reserved' | 'not_tracked' | 'inventory_off';
  warehouseId: string | null;
  skipped: { productId: string; reason: string }[];
}

export interface SalesOrder {
  id: string;
  organizationId: string;
  /** `PED-AAAA-NNNNNN`. */
  number: string;
  status: OrderStatus;
  /** Cotización aceptada de la que salió (null si es directo). */
  quoteId: string | null;
  quoteNumber: string | null;
  /** Un pedido es siempre de un cliente del catálogo: un prospecto se convierte en cliente antes de pedir. */
  customerId: string;
  customer: CustomerSnapshot;
  establishmentId: string | null;
  /** Bodega de donde sale. Sin ella, inventario usa la del establecimiento y, si no hay, la PRINCIPAL. */
  warehouseId: string | null;
  issueDate: string; // YYYY-MM-DD
  promisedDate: string | null; // YYYY-MM-DD
  deliveryAddress: string | null;
  currency: string;
  countryCode: string;
  notes: string | null;
  lines: OrderLine[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  taxTotals: TaxTotal[];
  creditCheck: CreditCheck | null;
  creditOverrideBy: string | null;
  creditOverrideReason: string | null;
  stock: OrderStockInfo | null;
  createdBy: string;
  confirmedAt: Date | null;
  confirmedBy: string | null;
  cancelledAt: Date | null;
  cancelledBy: string | null;
  cancelReason: string | null;
  closedAt: Date | null;
  closedBy: string | null;
  closeReason: string | null;
  rowVersion: number;
  createdAt: Date;
  updatedAt: Date;
}
