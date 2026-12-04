import type { CreditCheck } from './types.js';

export interface ErrorDetail {
  field: string;
  message: string;
}

export abstract class AppError extends Error {
  abstract readonly code: string;
  abstract readonly httpStatus: number;
  readonly details?: ErrorDetail[];

  constructor(message: string, details?: ErrorDetail[]) {
    super(message);
    this.name = new.target.name;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ValidationError extends AppError {
  readonly code = 'VALIDATION_ERROR';
  readonly httpStatus = 422;
  constructor(details: ErrorDetail[], message = 'La petición no es válida.') {
    super(message, details);
  }
}

export class OrganizationContextRequiredError extends AppError {
  readonly code = 'ORG_CONTEXT_REQUIRED';
  readonly httpStatus = 401;
  constructor(message = 'Falta el contexto de organización.') { super(message); }
}

export class UserContextRequiredError extends AppError {
  readonly code = 'USER_CONTEXT_REQUIRED';
  readonly httpStatus = 401;
  constructor(message = 'Falta el contexto de usuario.') { super(message); }
}

export class ForbiddenError extends AppError {
  readonly code = 'FORBIDDEN';
  readonly httpStatus = 403;
  constructor(message = 'Permiso insuficiente.') { super(message); }
}

export class QuoteNotFoundError extends AppError {
  readonly code = 'QUOTE_NOT_FOUND';
  readonly httpStatus = 404;
  constructor(message = 'Cotización no encontrada.') { super(message); }
}

/** El paso no vale desde el estado actual (p. ej. editar una cotización ya enviada, aceptar un borrador). */
export class InvalidQuoteStateError extends AppError {
  readonly code = 'INVALID_QUOTE_STATE';
  readonly httpStatus = 409;
  constructor(message: string) { super(message); }
}

/** Ya hay una versión nueva en borrador de esta cotización: se edita esa, no se abre otra. */
export class RevisionAlreadyOpenError extends AppError {
  readonly code = 'REVISION_ALREADY_OPEN';
  readonly httpStatus = 409;
  readonly revisionId: string;
  constructor(revisionId: string, message = 'Ya hay una versión nueva en borrador de esta cotización.') {
    super(message);
    this.revisionId = revisionId;
  }
}

/** Otra persona guardó la cotización entre que se abrió y se guardó. El cliente recibe la versión actual para recargar. */
export class VersionConflictError extends AppError {
  readonly code = 'VERSION_CONFLICT';
  readonly httpStatus = 409;
  readonly currentVersion: number;
  constructor(currentVersion: number, message = 'Otra persona cambió esta cotización. Recarga para ver la versión actual.') {
    super(message);
    this.currentVersion = currentVersion;
  }
}

export class ProductNotFoundError extends AppError {
  readonly code = 'PRODUCT_NOT_FOUND';
  readonly httpStatus = 422;
  constructor(productId: string) {
    super('Uno de los productos no existe.', [{ field: 'lines', message: `El producto ${productId} no existe.` }]);
  }
}

export class ProductDisabledError extends AppError {
  readonly code = 'PRODUCT_DISABLED';
  readonly httpStatus = 422;
  constructor(name: string) {
    super(`El producto «${name}» está desactivado.`, [{ field: 'lines', message: `El producto «${name}» está desactivado.` }]);
  }
}

export class CustomerNotFoundError extends AppError {
  readonly code = 'CUSTOMER_NOT_FOUND';
  readonly httpStatus = 422;
  constructor() {
    super('El cliente no existe.', [{ field: 'customerId', message: 'El cliente no existe.' }]);
  }
}

/** product-service, tax-service o customer-service no respondieron: no se adivina el impuesto de una línea. */
export class CatalogUnavailableError extends AppError {
  readonly code = 'CATALOG_UNAVAILABLE';
  readonly httpStatus = 503;
  constructor(message = 'No se pudo consultar el catálogo. Intenta de nuevo en un momento.') { super(message); }
}

export class OrderNotFoundError extends AppError {
  readonly code = 'ORDER_NOT_FOUND';
  readonly httpStatus = 404;
  constructor(message = 'Pedido no encontrado.') { super(message); }
}

/** El paso no vale desde el estado actual (p. ej. editar un pedido confirmado, anular un borrador). */
export class InvalidOrderStateError extends AppError {
  readonly code = 'INVALID_ORDER_STATE';
  readonly httpStatus = 409;
  constructor(message: string) { super(message); }
}

/** La cotización ya tiene un pedido vigente: se abre ese, no otro. */
export class QuoteAlreadyOrderedError extends AppError {
  readonly code = 'QUOTE_ALREADY_ORDERED';
  readonly httpStatus = 409;
  readonly orderId: string;
  constructor(orderId: string, message = 'Esta cotización ya tiene un pedido.') {
    super(message);
    this.orderId = orderId;
  }
}

/**
 * Confirmar haría pasar al cliente su cupo de crédito. La respuesta lleva las cifras (cupo, saldo, comprometido, este pedido) para
 * que la pantalla las muestre y, a quien tenga `credit_limit:override`, le ofrezca liberarlo con un motivo.
 */
export class CreditLimitExceededError extends AppError {
  readonly code = 'CREDIT_LIMIT_EXCEEDED';
  readonly httpStatus = 409;
  readonly creditCheck: CreditCheck;
  constructor(creditCheck: CreditCheck, message = 'Este pedido pasa el cupo de crédito del cliente.') {
    super(message);
    this.creditCheck = creditCheck;
  }
}

/** No alcanza el stock de la bodega para algún producto (inventario lo dijo al reservar). */
export class InsufficientStockError extends AppError {
  readonly code = 'INSUFFICIENT_STOCK';
  readonly httpStatus = 409;
  readonly shortages: { productId: string; productName: string; requested: string; available: string }[];
  constructor(shortages: { productId: string; productName: string; requested: string; available: string }[]) {
    super(
      shortages.length === 1
        ? `No hay stock suficiente de «${shortages[0]!.productName}» en la bodega.`
        : `No hay stock suficiente de ${shortages.length} productos en la bodega.`,
    );
    this.shortages = shortages;
  }
}

/** Tesorería, el catálogo de módulos o inventario no respondieron: no se confirma a ciegas un pedido que debía revisar cupo o stock. */
export class DependencyUnavailableError extends AppError {
  readonly code = 'DEPENDENCY_UNAVAILABLE';
  readonly httpStatus = 503;
  constructor(message = 'No se pudo revisar el crédito o el stock. Intenta de nuevo en un momento.') { super(message); }
}
