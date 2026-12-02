import type { CustomerCatalog, CustomerInfo, ProductCatalog, ProductInfo, TaxRateCatalog, TaxRateInfo } from '../../application/ports.js';
import { CatalogUnavailableError } from '../../domain/errors.js';

/**
 * sales-service llama a product-service, tax-service y customer-service directo (servicio a servicio, sin pasar por el gateway),
 * así que pone él mismo las cabeceras que esos servicios esperan del gateway, igual que billing-service. Un 404 es «no existe»;
 * cualquier otro fallo es `CatalogUnavailableError` (503): una línea con impuestos adivinados es peor que un reintento.
 */

const TIMEOUT_MS = 5_000;

async function getJson(url: string, headers: Record<string, string>): Promise<unknown | null> {
  let res: Response;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    console.warn(`[sales][catalog] sin respuesta de ${url}:`, err);
    throw new CatalogUnavailableError();
  }
  if (res.status === 404) return null;
  if (!res.ok) {
    console.warn(`[sales][catalog] ${url} respondió ${res.status}`);
    throw new CatalogUnavailableError();
  }
  try {
    return await res.json();
  } catch {
    throw new CatalogUnavailableError();
  }
}

export class HttpProductCatalog implements ProductCatalog {
  constructor(private readonly baseUrl: string) {}

  async findById(organizationId: string, productId: string): Promise<ProductInfo | null> {
    const data = (await getJson(`${this.baseUrl}/products/${encodeURIComponent(productId)}`, {
      'X-Organization-Id': organizationId,
      'X-Permissions': 'product:read',
    })) as {
      id: string;
      name: string;
      sku: string | null;
      status: string;
      priceIncludesTax?: boolean;
      taxes?: { taxRateId: string; kind: string }[];
    } | null;
    if (!data) return null;
    return {
      id: data.id,
      name: data.name,
      sku: data.sku ?? null,
      status: data.status,
      priceIncludesTax: data.priceIncludesTax ?? false,
      taxes: (data.taxes ?? []).map((t) => ({ taxRateId: t.taxRateId, kind: t.kind })),
    };
  }
}

/**
 * tax-service no tiene `GET /tax-rates/:id`, solo la lista por país: se trae entera y se cachea un minuto por país (como billing),
 * para no repetir la llamada en cada línea.
 */
export class HttpTaxRateCatalog implements TaxRateCatalog {
  private cache = new Map<string, { rates: TaxRateInfo[]; expiresAt: number }>();
  private readonly ttlMs = 60_000;

  constructor(private readonly baseUrl: string) {}

  async findRate(countryCode: string, taxRateId: string): Promise<TaxRateInfo | null> {
    const rates = await this.ratesFor(countryCode);
    return rates.find((r) => r.id === taxRateId) ?? null;
  }

  private async ratesFor(countryCode: string): Promise<TaxRateInfo[]> {
    const cached = this.cache.get(countryCode);
    if (cached && cached.expiresAt > Date.now()) return cached.rates;
    const data = (await getJson(`${this.baseUrl}/countries/${encodeURIComponent(countryCode)}/tax-rates`, {
      'X-User-Id': 'sales-service',
    })) as { id: string; percentage: string | number; kind: string }[] | null;
    const rates = Array.isArray(data) ? data.map((r) => ({ id: r.id, percentage: String(r.percentage), kind: r.kind })) : [];
    this.cache.set(countryCode, { rates, expiresAt: Date.now() + this.ttlMs });
    return rates;
  }
}

export class HttpCustomerCatalog implements CustomerCatalog {
  constructor(private readonly baseUrl: string) {}

  async findById(organizationId: string, customerId: string): Promise<CustomerInfo | null> {
    const data = (await getJson(`${this.baseUrl}/customers/${encodeURIComponent(customerId)}`, {
      'X-Organization-Id': organizationId,
      'X-Permissions': 'customer:read',
    })) as {
      id: string;
      businessName: string;
      tradeName: string | null;
      identification: string | null;
      email: string | null;
      phone: string | null;
      status: string;
    } | null;
    if (!data) return null;
    return {
      id: data.id,
      businessName: data.businessName,
      tradeName: data.tradeName ?? null,
      identification: data.identification ?? null,
      email: data.email ?? null,
      phone: data.phone ?? null,
      status: data.status,
    };
  }
}
