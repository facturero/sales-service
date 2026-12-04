import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  // 3023: 3022 es feedback-service, el último ocupado (ver docker-compose.yml y los k8s/service.yaml).
  PORT: z.coerce.number().int().positive().default(3023),
  DB_HOST: z.string().min(1),
  DB_PORT: z.coerce.number().int().positive().default(3306),
  DB_USER: z.string().min(1),
  DB_PASSWORD: z.string().default(''),
  DB_NAME: z.string().min(1),
  RABBITMQ_URL: z.string().optional(),
  CORS_ORIGIN: z.string().default('*'),
  // Las líneas se calculan igual que en billing: producto (precio con o sin IVA, impuestos asignados) y porcentaje de cada tasa.
  PRODUCT_SERVICE_URL: z.string().default('http://product-service-node:3006'),
  TAX_SERVICE_URL: z.string().default('http://tax-service:3005'),
  CUSTOMER_SERVICE_URL: z.string().default('http://customer-service-node:3004'),
  // Pedidos (entregable 2): al confirmar se lee el cupo en tesorería (solo si la organización tiene cuentas por cobrar, que dice el
  // catálogo de módulos) y se aparta el stock en inventario.
  TREASURY_SERVICE_URL: z.string().default('http://treasury-service-node:3018'),
  PLUGIN_CATALOG_SERVICE_URL: z.string().default('http://plugin-catalog-service:3011'),
  INVENTORY_SERVICE_URL: z.string().default('http://inventory-service-node:3013'),
  // Zona horaria con la que se decide qué cotización venció «hoy» (igual que ORG_TIMEZONE de tesorería y proyectos).
  ORG_TIMEZONE: z.string().default('America/Guayaquil'),
  // 0 apaga el proceso que pasa a «vencida» las cotizaciones enviadas fuera de plazo (pruebas, réplicas extra).
  EXPIRE_INTERVAL_MS: z.coerce.number().int().min(0).default(60 * 60 * 1000),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  console.error(`Configuración de entorno inválida:\n${issues}`);
  process.exit(1);
}

export const config = parsed.data;
