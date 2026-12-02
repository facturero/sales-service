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
