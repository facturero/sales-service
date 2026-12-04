import type { Context } from 'hono';
import { z } from 'zod';
import { ValidationError } from '../../domain/errors.js';
import { MAX_LINES } from '../../application/use-cases/quote-use-cases.js';
import { MAX_ORDER_LINES } from '../../application/use-cases/order-use-cases.js';
import type { OrderStatus, QuoteStatus } from '../../domain/types.js';

const uuid = z.string().guid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida (AAAA-MM-DD).');
const optionalText = (max: number) => z.string().max(max, `Máximo ${max} caracteres.`).nullable().optional();

/**
 * Precio como texto decimal positivo, el mismo formato que recibe billing (`"11.50"`). Hasta 6 decimales: billing redondea a
 * centavos igual que aquí (ver domain/pricing.ts), así que lo que se cotiza es lo que se factura.
 */
const decimal = z.string().trim().regex(/^\d{1,12}(\.\d{1,6})?$/, 'Precio inválido (usa punto decimal, p. ej. 11.50).');

const line = z.object({
  productId: uuid,
  description: optionalText(500),
  quantity: z.number().positive('La cantidad debe ser mayor que cero.').max(1_000_000_000, 'Cantidad demasiado grande.'),
  unitPrice: decimal,
  discountCents: z.number().int().min(0, 'El descuento no puede ser negativo.').optional(),
});

export const quoteSchema = z.object({
  customerId: uuid.nullable().optional(),
  prospectName: optionalText(255),
  prospectEmail: z.email('Correo inválido.').max(255).nullable().optional(),
  establishmentId: uuid.nullable().optional(),
  issueDate: date.nullable().optional(),
  validUntil: date.nullable().optional(),
  notes: optionalText(5_000),
  terms: optionalText(5_000),
  lines: z.array(line).max(MAX_LINES, `Una cotización admite hasta ${MAX_LINES} líneas.`),
});

export const updateQuoteSchema = quoteSchema.extend({
  /** La `rowVersion` que la pantalla tenía abierta: si otra persona guardó antes, 409 con la versión actual. */
  expectedVersion: z.number().int().positive(),
});

export const rejectQuoteSchema = z.object({
  reason: optionalText(500),
});

export const orderSchema = z.object({
  customerId: uuid,
  establishmentId: uuid.nullable().optional(),
  warehouseId: uuid.nullable().optional(),
  issueDate: date.nullable().optional(),
  promisedDate: date.nullable().optional(),
  deliveryAddress: optionalText(500),
  notes: optionalText(5_000),
  lines: z.array(line).max(MAX_ORDER_LINES, `Un pedido admite hasta ${MAX_ORDER_LINES} líneas.`),
});

export const updateOrderSchema = orderSchema.extend({
  expectedVersion: z.number().int().positive(),
});

export const fromQuoteSchema = z.object({
  quoteId: uuid,
});

export const confirmOrderSchema = z.object({
  expectedVersion: z.number().int().positive(),
  /** Solo con `credit_limit:override`: confirmar aunque pase el cupo, con el motivo que queda en la bitácora. */
  creditOverrideReason: optionalText(500),
});

export const orderReasonSchema = z.object({
  reason: optionalText(500),
});

export const ORDER_STATUSES: OrderStatus[] = ['draft', 'confirmed', 'cancelled', 'closed'];

export const QUOTE_STATUSES: QuoteStatus[] = ['draft', 'sent', 'accepted', 'rejected', 'expired', 'superseded'];

export async function parseBody<S extends z.ZodTypeAny>(c: Context, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new ValidationError([{ field: 'body', message: 'El cuerpo debe ser JSON.' }]);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError(parsed.error.issues.map((i) => ({ field: i.path.join('.') || 'body', message: i.message })));
  }
  return parsed.data;
}

/** Los ids de la ruta también se validan: un id que no es uuid es 404, no un error de la base. */
export function isUuid(value: string | undefined): value is string {
  return !!value && uuid.safeParse(value).success;
}
