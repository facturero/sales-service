import { DataTypes, Model, type CreationOptional, type InferAttributes, type InferCreationAttributes } from 'sequelize';
import { sequelize } from './sequelize.js';

// ── Numeración (migrations/20261202100000-create-sales-tables.cjs) ─────────

export class SequenceModel extends Model<InferAttributes<SequenceModel>, InferCreationAttributes<SequenceModel>> {
  declare organization_id: string;
  declare doc_type: string;
  declare year: number;
  declare last_number: number;
}

SequenceModel.init(
  {
    organization_id: { type: DataTypes.CHAR(36), primaryKey: true },
    doc_type: { type: DataTypes.STRING(20), primaryKey: true },
    year: { type: DataTypes.INTEGER, primaryKey: true },
    last_number: { type: DataTypes.INTEGER, allowNull: false },
  },
  { sequelize, tableName: 'sequences', timestamps: false },
);

// ── Cotizaciones ─────────────────────────────────────────────────────────────

export class QuoteModel extends Model<InferAttributes<QuoteModel>, InferCreationAttributes<QuoteModel>> {
  declare id: string;
  declare organization_id: string;
  declare number: string;
  declare version: number;
  declare root_quote_id: string;
  declare previous_quote_id: string | null;
  declare status: string;
  declare customer_id: string | null;
  declare customer_snapshot: unknown;
  declare prospect_name: string | null;
  declare prospect_email: string | null;
  declare establishment_id: string | null;
  declare issue_date: string;
  declare valid_until: string;
  declare currency: string;
  declare country_code: string;
  declare notes: string | null;
  declare terms: string | null;
  // BIGINT: mysql2 lo entrega como número mientras quepa (los centavos de una cotización caben de sobra); se pasa por Number() al leer.
  declare subtotal_cents: number;
  declare discount_cents: number;
  declare tax_cents: number;
  declare total_cents: number;
  declare tax_totals: unknown;
  declare created_by: string;
  declare sent_at: Date | null;
  declare sent_by: string | null;
  declare decided_at: Date | null;
  declare decided_by: string | null;
  declare decision_reason: string | null;
  declare row_version: number;
  declare created_at: Date;
  declare updated_at: Date;
  declare lines?: CreationOptional<QuoteLineModel[]>;
}

QuoteModel.init(
  {
    id: { type: DataTypes.CHAR(36), primaryKey: true },
    organization_id: { type: DataTypes.CHAR(36), allowNull: false },
    number: { type: DataTypes.STRING(30), allowNull: false },
    version: { type: DataTypes.INTEGER, allowNull: false },
    root_quote_id: { type: DataTypes.CHAR(36), allowNull: false },
    previous_quote_id: { type: DataTypes.CHAR(36), allowNull: true },
    status: { type: DataTypes.STRING(20), allowNull: false },
    customer_id: { type: DataTypes.CHAR(36), allowNull: true },
    customer_snapshot: { type: DataTypes.JSON, allowNull: true },
    prospect_name: { type: DataTypes.STRING(255), allowNull: true },
    prospect_email: { type: DataTypes.STRING(255), allowNull: true },
    establishment_id: { type: DataTypes.CHAR(36), allowNull: true },
    issue_date: { type: DataTypes.DATEONLY, allowNull: false },
    valid_until: { type: DataTypes.DATEONLY, allowNull: false },
    currency: { type: DataTypes.CHAR(3), allowNull: false },
    country_code: { type: DataTypes.CHAR(2), allowNull: false },
    notes: { type: DataTypes.TEXT, allowNull: true },
    terms: { type: DataTypes.TEXT, allowNull: true },
    subtotal_cents: { type: DataTypes.BIGINT, allowNull: false },
    discount_cents: { type: DataTypes.BIGINT, allowNull: false },
    tax_cents: { type: DataTypes.BIGINT, allowNull: false },
    total_cents: { type: DataTypes.BIGINT, allowNull: false },
    tax_totals: { type: DataTypes.JSON, allowNull: false },
    created_by: { type: DataTypes.CHAR(36), allowNull: false },
    sent_at: { type: DataTypes.DATE, allowNull: true },
    sent_by: { type: DataTypes.CHAR(36), allowNull: true },
    decided_at: { type: DataTypes.DATE, allowNull: true },
    decided_by: { type: DataTypes.CHAR(36), allowNull: true },
    decision_reason: { type: DataTypes.STRING(500), allowNull: true },
    row_version: { type: DataTypes.INTEGER, allowNull: false },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  },
  { sequelize, tableName: 'quotes', timestamps: false },
);

export class QuoteLineModel extends Model<InferAttributes<QuoteLineModel>, InferCreationAttributes<QuoteLineModel>> {
  declare id: string;
  declare quote_id: string;
  declare position: number;
  declare product_id: string;
  declare product_name: string;
  declare sku: string | null;
  declare description: string;
  // DECIMAL: Sequelize lo devuelve como texto.
  declare quantity: string;
  declare entered_unit_price_cents: number;
  declare entered_discount_cents: number;
  declare price_includes_tax: boolean;
  declare unit_price_cents: number;
  declare discount_cents: number;
  declare subtotal_cents: number;
  declare tax_cents: number;
  declare total_cents: number;
  declare taxes: unknown;
}

QuoteLineModel.init(
  {
    id: { type: DataTypes.CHAR(36), primaryKey: true },
    quote_id: { type: DataTypes.CHAR(36), allowNull: false },
    position: { type: DataTypes.INTEGER, allowNull: false },
    product_id: { type: DataTypes.CHAR(36), allowNull: false },
    product_name: { type: DataTypes.STRING(255), allowNull: false },
    sku: { type: DataTypes.STRING(100), allowNull: true },
    description: { type: DataTypes.STRING(500), allowNull: false },
    quantity: { type: DataTypes.DECIMAL(18, 6), allowNull: false },
    entered_unit_price_cents: { type: DataTypes.BIGINT, allowNull: false },
    entered_discount_cents: { type: DataTypes.BIGINT, allowNull: false },
    price_includes_tax: { type: DataTypes.BOOLEAN, allowNull: false },
    unit_price_cents: { type: DataTypes.BIGINT, allowNull: false },
    discount_cents: { type: DataTypes.BIGINT, allowNull: false },
    subtotal_cents: { type: DataTypes.BIGINT, allowNull: false },
    tax_cents: { type: DataTypes.BIGINT, allowNull: false },
    total_cents: { type: DataTypes.BIGINT, allowNull: false },
    taxes: { type: DataTypes.JSON, allowNull: false },
  },
  { sequelize, tableName: 'quote_lines', timestamps: false },
);

QuoteModel.hasMany(QuoteLineModel, { foreignKey: 'quote_id', as: 'lines' });

// ── Outbox ───────────────────────────────────────────────────────────────────

export class OutboxModel extends Model<InferAttributes<OutboxModel>, InferCreationAttributes<OutboxModel>> {
  declare id: string;
  declare aggregate_type: string;
  declare aggregate_id: string;
  declare type: string;
  declare payload: unknown;
  declare occurred_at: Date;
  declare processed_at: Date | null;
}

OutboxModel.init(
  {
    id: { type: DataTypes.CHAR(36), primaryKey: true },
    aggregate_type: { type: DataTypes.STRING(50), allowNull: false },
    aggregate_id: { type: DataTypes.CHAR(36), allowNull: false },
    type: { type: DataTypes.STRING(100), allowNull: false },
    payload: { type: DataTypes.JSON, allowNull: false },
    occurred_at: { type: DataTypes.DATE, allowNull: false },
    processed_at: { type: DataTypes.DATE, allowNull: true },
  },
  { sequelize, tableName: 'outbox_messages', timestamps: false },
);
