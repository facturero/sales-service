import type {
  PluginStatusGateway,
  ReceivablesGateway,
  StockReservationGateway,
  StockReservationOutcome,
  StockReservationRequest,
} from '../../application/ports.js';
import { DependencyUnavailableError, InsufficientStockError, ValidationError } from '../../domain/errors.js';

/**
 * Lo que el pedido consulta a otros servicios al confirmarse, servicio a servicio (sin pasar por el gateway), con las cabeceras que
 * esos servicios esperan del gateway. Regla común: si el otro servicio no responde, `DependencyUnavailableError` (503). Un pedido que
 * debía revisar el cupo o apartar stock no se confirma a ciegas; quien vende reintenta en un momento.
 */

const TIMEOUT_MS = 5_000;
const SERVICE_USER = 'sales-service';

async function call(url: string, init: RequestInit, what: string): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    console.warn(`[sales][${what}] sin respuesta de ${url}:`, err);
    throw new DependencyUnavailableError();
  }
}

async function readJson<T>(res: Response, what: string): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch {
    console.warn(`[sales][${what}] respuesta que no es JSON (${res.status})`);
    throw new DependencyUnavailableError();
  }
}

/** Cupo (condiciones del cliente) y saldo (estado de cuenta, neto de anticipos) en treasury-service. */
export class HttpReceivablesGateway implements ReceivablesGateway {
  constructor(private readonly baseUrl: string) {}

  async creditOf(organizationId: string, customerId: string): Promise<{ limitCents: number | null; balanceCents: number }> {
    const headers = { 'X-Organization-Id': organizationId, 'X-Permissions': 'receivable:read', 'X-User-Id': SERVICE_USER };
    const id = encodeURIComponent(customerId);
    const termsRes = await call(`${this.baseUrl}/treasury/customers/${id}/terms`, { headers }, 'tesoreria');
    if (!termsRes.ok) {
      console.warn(`[sales][tesoreria] condiciones respondió ${termsRes.status}`);
      throw new DependencyUnavailableError();
    }
    // Tesorería responde `null` cuando el cliente no tiene condiciones: sin cupo configurado no hay nada que comparar.
    const terms = await readJson<{ creditLimitCents: number | null } | null>(termsRes, 'tesoreria');
    if (!terms || terms.creditLimitCents === null || terms.creditLimitCents === undefined) return { limitCents: null, balanceCents: 0 };

    const statementRes = await call(`${this.baseUrl}/treasury/customers/${id}/statement`, { headers }, 'tesoreria');
    if (!statementRes.ok) {
      console.warn(`[sales][tesoreria] estado de cuenta respondió ${statementRes.status}`);
      throw new DependencyUnavailableError();
    }
    const statement = await readJson<{ netCents: number }>(statementRes, 'tesoreria');
    return { limitCents: Number(terms.creditLimitCents), balanceCents: Number(statement.netCents ?? 0) };
  }
}

/**
 * Módulos activos de la organización, según plugin-catalog-service (el mismo endpoint que usa inventario en su arranque en frío). Se
 * guarda 30 s por organización: confirmar varios pedidos seguidos no repite la consulta, y un módulo recién activado se nota enseguida.
 */
export class HttpPluginStatusGateway implements PluginStatusGateway {
  private cache = new Map<string, { active: Set<string>; expiresAt: number }>();
  private readonly ttlMs = 30_000;

  constructor(private readonly baseUrl: string) {}

  async isActive(organizationId: string, pluginCode: string): Promise<boolean> {
    const cached = this.cache.get(organizationId);
    if (cached && cached.expiresAt > Date.now()) return cached.active.has(pluginCode);
    const res = await call(
      `${this.baseUrl}/organizations/me/plugins`,
      { headers: { 'X-Organization-Id': organizationId, 'X-User-Id': SERVICE_USER } },
      'modulos',
    );
    if (!res.ok) {
      console.warn(`[sales][modulos] plugin-catalog respondió ${res.status}`);
      throw new DependencyUnavailableError();
    }
    const rows = await readJson<{ pluginCode?: string; status?: string }[]>(res, 'modulos');
    const active = new Set(rows.filter((r) => r.status === 'active' && r.pluginCode).map((r) => r.pluginCode!));
    this.cache.set(organizationId, { active, expiresAt: Date.now() + this.ttlMs });
    return active.has(pluginCode);
  }
}

/**
 * Reservas en inventory-service. `inventory:reserve` es el permiso de servicio a servicio de esas rutas: lo pone ventas, no quien vende
 * (que confirma con `sales_order:manage`).
 */
export class HttpStockReservationGateway implements StockReservationGateway {
  constructor(private readonly baseUrl: string) {}

  private headers(organizationId: string): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'X-Organization-Id': organizationId,
      'X-Permissions': 'inventory:reserve',
      'X-User-Id': SERVICE_USER,
    };
  }

  async reserve(organizationId: string, request: StockReservationRequest): Promise<StockReservationOutcome> {
    const res = await call(
      `${this.baseUrl}/stock/reservations`,
      {
        method: 'POST',
        headers: this.headers(organizationId),
        body: JSON.stringify({
          referenceType: 'sales_order',
          referenceId: request.orderId,
          warehouseId: request.warehouseId,
          establishmentId: request.establishmentId,
          // Inventario guarda DECIMAL(18,4): una cantidad con más decimales se redondea aquí, igual que la redondearía la base.
          lines: request.lines.map((l) => ({ productId: l.productId, quantity: l.quantity.toFixed(4) })),
          ttlSeconds: request.ttlSeconds,
        }),
      },
      'inventario',
    );
    if (res.ok) return readJson<StockReservationOutcome>(res, 'inventario');

    const body = await res.json().catch(() => null) as
      | { code?: string; message?: string; shortages?: { productId: string; requested: string; available: string }[] }
      | null;
    if (body?.code === 'INSUFFICIENT_STOCK' && Array.isArray(body.shortages)) {
      // El nombre lo pone el caso de uso, que tiene las líneas del pedido.
      throw new InsufficientStockError(body.shortages.map((s) => ({ ...s, productName: s.productId })));
    }
    if (body?.code === 'WAREHOUSE_NOT_FOUND') {
      throw new ValidationError([{ field: 'warehouseId', message: 'La bodega no existe. Elige otra.' }]);
    }
    if (body?.code === 'DEFAULT_WAREHOUSE_MISSING') {
      throw new ValidationError([{ field: 'warehouseId', message: 'No hay bodega principal: elige la bodega del pedido.' }]);
    }
    if (res.status === 422 && body?.code === 'VALIDATION_ERROR') {
      throw new ValidationError([{ field: 'warehouseId', message: body.message ?? 'La bodega no sirve para este pedido.' }]);
    }
    console.warn(`[sales][inventario] reservar respondió ${res.status} ${body?.code ?? ''}`);
    throw new DependencyUnavailableError();
  }

  async release(organizationId: string, orderId: string): Promise<void> {
    try {
      const res = await fetch(`${this.baseUrl}/stock/reservations/sales_order/${encodeURIComponent(orderId)}/release`, {
        method: 'POST',
        headers: this.headers(organizationId),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) console.warn(`[sales][inventario] liberar ${orderId} respondió ${res.status}; la reserva provisional vencerá sola`);
    } catch (err) {
      console.warn(`[sales][inventario] no se pudo liberar ${orderId}; la reserva provisional vencerá sola:`, err);
    }
  }
}
