import { centsToDecimal } from '../../domain/pricing.js';
import type { Quote, SalesOrder } from '../../domain/types.js';
import type { QuoteDetail } from '../../application/use-cases/quote-use-cases.js';

/**
 * Lo que ve el cliente HTTP. Los importes van en centavos (enteros) como en el resto del ERP; el precio escrito se devuelve además
 * como texto decimal, que es lo que la pantalla vuelve a mandar al editar (y lo que se le pasará a billing al facturar).
 */
export function quoteSummaryDto(q: Quote) {
  return {
    id: q.id,
    number: q.number,
    version: q.version,
    status: q.status,
    customerId: q.customerId,
    customerName: q.customer?.businessName ?? q.prospectName,
    isProspect: !q.customerId,
    issueDate: q.issueDate,
    validUntil: q.validUntil,
    currency: q.currency,
    totalCents: q.totalCents,
    lineCount: q.lines.length,
    sentAt: q.sentAt?.toISOString() ?? null,
    decidedAt: q.decidedAt?.toISOString() ?? null,
    updatedAt: q.updatedAt.toISOString(),
  };
}

export function quoteDto(q: Quote) {
  return {
    ...quoteSummaryDto(q),
    rootQuoteId: q.rootQuoteId,
    previousQuoteId: q.previousQuoteId,
    customer: q.customer,
    prospectName: q.prospectName,
    prospectEmail: q.prospectEmail,
    establishmentId: q.establishmentId,
    countryCode: q.countryCode,
    notes: q.notes,
    terms: q.terms,
    subtotalCents: q.subtotalCents,
    discountCents: q.discountCents,
    taxCents: q.taxCents,
    taxTotals: q.taxTotals,
    lines: q.lines.map((l) => ({
      id: l.id,
      position: l.position,
      productId: l.productId,
      productName: l.productName,
      sku: l.sku,
      description: l.description,
      quantity: l.quantity,
      unitPrice: centsToDecimal(l.enteredUnitPriceCents),
      enteredUnitPriceCents: l.enteredUnitPriceCents,
      enteredDiscountCents: l.enteredDiscountCents,
      priceIncludesTax: l.priceIncludesTax,
      unitPriceCents: l.unitPriceCents,
      discountCents: l.discountCents,
      subtotalCents: l.subtotalCents,
      taxCents: l.taxCents,
      totalCents: l.totalCents,
      taxes: l.taxes,
    })),
    createdBy: q.createdBy,
    sentBy: q.sentBy,
    decidedBy: q.decidedBy,
    decisionReason: q.decisionReason,
    rowVersion: q.rowVersion,
    createdAt: q.createdAt.toISOString(),
  };
}

export function quoteDetailDto(d: QuoteDetail) {
  return {
    ...quoteDto(d.quote),
    versions: d.versions.map((v) => ({ ...v, sentAt: v.sentAt?.toISOString() ?? null })),
  };
}

export function orderSummaryDto(o: SalesOrder) {
  return {
    id: o.id,
    number: o.number,
    status: o.status,
    quoteId: o.quoteId,
    quoteNumber: o.quoteNumber,
    customerId: o.customerId,
    customerName: o.customer.businessName,
    issueDate: o.issueDate,
    promisedDate: o.promisedDate,
    currency: o.currency,
    totalCents: o.totalCents,
    lineCount: o.lines.length,
    stockStatus: o.stock?.status ?? null,
    creditOverridden: o.creditOverrideBy !== null,
    confirmedAt: o.confirmedAt?.toISOString() ?? null,
    updatedAt: o.updatedAt.toISOString(),
  };
}

export function orderDto(o: SalesOrder) {
  return {
    ...orderSummaryDto(o),
    customer: o.customer,
    establishmentId: o.establishmentId,
    warehouseId: o.warehouseId,
    deliveryAddress: o.deliveryAddress,
    countryCode: o.countryCode,
    notes: o.notes,
    subtotalCents: o.subtotalCents,
    discountCents: o.discountCents,
    taxCents: o.taxCents,
    taxTotals: o.taxTotals,
    lines: o.lines.map((l) => ({
      id: l.id,
      position: l.position,
      productId: l.productId,
      productName: l.productName,
      sku: l.sku,
      description: l.description,
      quantity: l.quantity,
      quantityReserved: l.quantityReserved,
      unitPrice: centsToDecimal(l.enteredUnitPriceCents),
      enteredUnitPriceCents: l.enteredUnitPriceCents,
      enteredDiscountCents: l.enteredDiscountCents,
      priceIncludesTax: l.priceIncludesTax,
      unitPriceCents: l.unitPriceCents,
      discountCents: l.discountCents,
      subtotalCents: l.subtotalCents,
      taxCents: l.taxCents,
      totalCents: l.totalCents,
      taxes: l.taxes,
    })),
    creditCheck: o.creditCheck,
    creditOverrideBy: o.creditOverrideBy,
    creditOverrideReason: o.creditOverrideReason,
    stock: o.stock,
    createdBy: o.createdBy,
    confirmedBy: o.confirmedBy,
    cancelledAt: o.cancelledAt?.toISOString() ?? null,
    cancelledBy: o.cancelledBy,
    cancelReason: o.cancelReason,
    closedAt: o.closedAt?.toISOString() ?? null,
    closedBy: o.closedBy,
    closeReason: o.closeReason,
    rowVersion: o.rowVersion,
    createdAt: o.createdAt.toISOString(),
  };
}
