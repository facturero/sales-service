'use strict';

/**
 * Entregable 1 de ventas (cotizaciones). Ver la ficha `servicios/sales-service.md` de la bóveda.
 *
 * - sequences: numeración por organización, tipo de documento y año, con `FOR UPDATE` (dos cotizaciones simultáneas nunca comparten
 *   número). Los pedidos y despachos (entregables 2 y 3) usan la misma tabla con otro `doc_type`.
 * - quotes: una fila por VERSIÓN; todas las versiones comparten `number` y `root_quote_id`. Los importes son centavos BIGINT y se
 *   calculan igual que billing (src/domain/pricing.ts). El cliente se congela en `customer_snapshot`.
 * - quote_lines: lo escrito (precio y descuento, con IVA si el producto lo incluye) y lo calculado sin impuestos; `taxes` es el
 *   snapshot de las tasas del momento.
 * - outbox_messages / processed_events: patrón Outbox, esquema de @facturero/outbox-relay 0.2.x (igual que projects-service).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('sequences', {
      organization_id: { type: Sequelize.CHAR(36), primaryKey: true },
      doc_type: { type: Sequelize.STRING(20), primaryKey: true },
      year: { type: Sequelize.INTEGER, primaryKey: true },
      last_number: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
    });

    await queryInterface.createTable('quotes', {
      id: { type: Sequelize.CHAR(36), primaryKey: true },
      organization_id: { type: Sequelize.CHAR(36), allowNull: false },
      number: { type: Sequelize.STRING(30), allowNull: false },
      version: { type: Sequelize.INTEGER, allowNull: false },
      root_quote_id: { type: Sequelize.CHAR(36), allowNull: false },
      previous_quote_id: { type: Sequelize.CHAR(36), allowNull: true },
      status: { type: Sequelize.STRING(20), allowNull: false },
      customer_id: { type: Sequelize.CHAR(36), allowNull: true },
      customer_snapshot: { type: Sequelize.JSON, allowNull: true },
      prospect_name: { type: Sequelize.STRING(255), allowNull: true },
      prospect_email: { type: Sequelize.STRING(255), allowNull: true },
      establishment_id: { type: Sequelize.CHAR(36), allowNull: true },
      issue_date: { type: Sequelize.DATEONLY, allowNull: false },
      valid_until: { type: Sequelize.DATEONLY, allowNull: false },
      currency: { type: Sequelize.CHAR(3), allowNull: false, defaultValue: 'USD' },
      country_code: { type: Sequelize.CHAR(2), allowNull: false, defaultValue: 'EC' },
      notes: { type: Sequelize.TEXT, allowNull: true },
      terms: { type: Sequelize.TEXT, allowNull: true },
      subtotal_cents: { type: Sequelize.BIGINT, allowNull: false, defaultValue: 0 },
      discount_cents: { type: Sequelize.BIGINT, allowNull: false, defaultValue: 0 },
      tax_cents: { type: Sequelize.BIGINT, allowNull: false, defaultValue: 0 },
      total_cents: { type: Sequelize.BIGINT, allowNull: false, defaultValue: 0 },
      tax_totals: { type: Sequelize.JSON, allowNull: false },
      created_by: { type: Sequelize.CHAR(36), allowNull: false },
      sent_at: { type: Sequelize.DATE, allowNull: true },
      sent_by: { type: Sequelize.CHAR(36), allowNull: true },
      decided_at: { type: Sequelize.DATE, allowNull: true },
      decided_by: { type: Sequelize.CHAR(36), allowNull: true },
      decision_reason: { type: Sequelize.STRING(500), allowNull: true },
      row_version: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 1 },
      created_at: { type: Sequelize.DATE, allowNull: false },
      updated_at: { type: Sequelize.DATE, allowNull: false },
    });
    await queryInterface.addIndex('quotes', ['organization_id', 'number', 'version'], { unique: true, name: 'quotes_org_number_version' });
    await queryInterface.addIndex('quotes', ['organization_id', 'status', 'issue_date'], { name: 'quotes_org_status_date' });
    await queryInterface.addIndex('quotes', ['organization_id', 'customer_id'], { name: 'quotes_org_customer' });
    await queryInterface.addIndex('quotes', ['root_quote_id'], { name: 'quotes_root' });
    // El proceso de vencimiento busca enviadas con validez pasada en todas las organizaciones.
    await queryInterface.addIndex('quotes', ['status', 'valid_until'], { name: 'quotes_status_valid_until' });

    await queryInterface.createTable('quote_lines', {
      id: { type: Sequelize.CHAR(36), primaryKey: true },
      quote_id: {
        type: Sequelize.CHAR(36),
        allowNull: false,
        references: { model: 'quotes', key: 'id' },
        onDelete: 'CASCADE',
      },
      position: { type: Sequelize.INTEGER, allowNull: false },
      product_id: { type: Sequelize.CHAR(36), allowNull: false },
      product_name: { type: Sequelize.STRING(255), allowNull: false },
      sku: { type: Sequelize.STRING(100), allowNull: true },
      description: { type: Sequelize.STRING(500), allowNull: false },
      quantity: { type: Sequelize.DECIMAL(18, 6), allowNull: false },
      entered_unit_price_cents: { type: Sequelize.BIGINT, allowNull: false },
      entered_discount_cents: { type: Sequelize.BIGINT, allowNull: false, defaultValue: 0 },
      price_includes_tax: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      unit_price_cents: { type: Sequelize.BIGINT, allowNull: false },
      discount_cents: { type: Sequelize.BIGINT, allowNull: false, defaultValue: 0 },
      subtotal_cents: { type: Sequelize.BIGINT, allowNull: false },
      tax_cents: { type: Sequelize.BIGINT, allowNull: false },
      total_cents: { type: Sequelize.BIGINT, allowNull: false },
      taxes: { type: Sequelize.JSON, allowNull: false },
    });
    await queryInterface.addIndex('quote_lines', ['quote_id', 'position'], { name: 'quote_lines_quote_position' });

    await queryInterface.createTable('outbox_messages', {
      id: { type: Sequelize.CHAR(36), primaryKey: true },
      aggregate_type: { type: Sequelize.STRING(50), allowNull: false },
      aggregate_id: { type: Sequelize.CHAR(36), allowNull: false },
      type: { type: Sequelize.STRING(100), allowNull: false },
      payload: { type: Sequelize.JSON, allowNull: false },
      occurred_at: { type: Sequelize.DATE, allowNull: false },
      processed_at: { type: Sequelize.DATE, allowNull: true },
    });
    await queryInterface.addIndex('outbox_messages', ['processed_at']);

    await queryInterface.createTable('processed_events', {
      id: { type: Sequelize.CHAR(36), primaryKey: true },
      event_type: { type: Sequelize.STRING(100), allowNull: false },
      routing_key: { type: Sequelize.STRING(200), allowNull: false },
      payload: { type: Sequelize.JSON, allowNull: false },
      status: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'processed' },
      last_error: { type: Sequelize.TEXT, allowNull: true },
      processed_at: { type: Sequelize.DATE, allowNull: false },
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('processed_events');
    await queryInterface.dropTable('outbox_messages');
    await queryInterface.dropTable('quote_lines');
    await queryInterface.dropTable('quotes');
    await queryInterface.dropTable('sequences');
  },
};
