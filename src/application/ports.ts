import type { Repositories } from '../domain/repositories.js';

/** Repositorios que comparten una transacción y saben cerrarla. */
export interface WriteUnitOfWork extends Repositories {
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

/** Abre unidades de trabajo de escritura: en producción, una transacción de Sequelize; en las pruebas, repos en memoria. */
export interface UnitOfWorkGateway {
  begin(): Promise<WriteUnitOfWork>;
  /** ¿El error deshizo la transacción entera y se puede repetir tal cual? En MySQL, un deadlock. */
  isRetryable?(err: unknown): boolean;
}

const MAX_ATTEMPTS = 5;

/**
 * Ejecuta `fn` dentro de una transacción: confirma si termina y deshace si lanza. El cambio y su evento del outbox van juntos o
 * no va ninguno (ver `audit-coverage.test.ts`).
 */
export async function inTransaction<T>(gateway: UnitOfWorkGateway, fn: (uow: WriteUnitOfWork) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    const uow = await gateway.begin();
    try {
      const result = await fn(uow);
      await uow.commit();
      return result;
    } catch (err) {
      await uow.rollback();
      if (attempt >= MAX_ATTEMPTS || !gateway.isRetryable?.(err)) throw err;
      // Espera corta y al azar: si los dos que chocaron reintentan a la vez, vuelven a chocar.
      await new Promise((ok) => setTimeout(ok, 5 + Math.random() * 20 * attempt));
    }
  }
}

export type Clock = () => Date;
export type IdGenerator = () => string;

// ── Catálogos de otros servicios (llamadas servicio a servicio, sin pasar por el gateway) ──

export interface ProductInfo {
  id: string;
  name: string;
  sku: string | null;
  status: string;
  priceIncludesTax: boolean;
  taxes: { taxRateId: string; kind: string }[];
}

export interface TaxRateInfo {
  id: string;
  percentage: string;
  kind: string;
}

export interface CustomerInfo {
  id: string;
  businessName: string;
  tradeName: string | null;
  identification: string | null;
  email: string | null;
  phone: string | null;
  status: string;
}

/** `null` = no existe (404). Si el servicio no responde, LANZA `CatalogUnavailableError`: nunca se adivina un impuesto. */
export interface ProductCatalog {
  findById(organizationId: string, productId: string): Promise<ProductInfo | null>;
}

export interface TaxRateCatalog {
  /** `null` = la tasa no está en el catálogo del país (billing la toma como 0 %, y aquí igual). */
  findRate(countryCode: string, taxRateId: string): Promise<TaxRateInfo | null>;
}

export interface CustomerCatalog {
  findById(organizationId: string, customerId: string): Promise<CustomerInfo | null>;
}

export interface Catalogs {
  products: ProductCatalog;
  taxRates: TaxRateCatalog;
  customers: CustomerCatalog;
}

// ── Integraciones del pedido (crédito, módulos, stock) ──────────────────────

/** Saldo y cupo del cliente según tesorería. LANZA `DependencyUnavailableError` si tesorería no responde. */
export interface ReceivablesGateway {
  /** `limitCents: null` = el cliente no tiene cupo configurado. */
  creditOf(organizationId: string, customerId: string): Promise<{ limitCents: number | null; balanceCents: number }>;
}

/** ¿La organización tiene activo un módulo? LANZA `DependencyUnavailableError` si el catálogo de módulos no responde. */
export interface PluginStatusGateway {
  isActive(organizationId: string, pluginCode: string): Promise<boolean>;
}

export interface StockReservationRequest {
  orderId: string;
  warehouseId: string | null;
  establishmentId: string | null;
  lines: { productId: string; quantity: number }[];
  /** Plazo de la reserva provisional: si la confirmación no termina, inventario la libera sola. */
  ttlSeconds: number;
}

export interface StockReservationOutcome {
  inventoryActive: boolean;
  warehouseId: string | null;
  reserved: { productId: string; quantity: string }[];
  skipped: { productId: string; reason: string }[];
}

/**
 * Reservas en inventory-service. `reserve` LANZA `InsufficientStockError` (con los productos que no alcanzan), `ValidationError` (bodega
 * que no existe o está desactivada) o `DependencyUnavailableError`. `release` no lanza por un fallo de red: lo registra, y la reserva
 * provisional vence sola.
 */
export interface StockReservationGateway {
  reserve(organizationId: string, request: StockReservationRequest): Promise<StockReservationOutcome>;
  release(organizationId: string, orderId: string): Promise<void>;
}

export interface OrderIntegrations {
  receivables: ReceivablesGateway;
  plugins: PluginStatusGateway;
  stock: StockReservationGateway;
}
