import { centsToDecimal } from '../../domain/pricing.js';
import type { Quote } from '../../domain/types.js';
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
