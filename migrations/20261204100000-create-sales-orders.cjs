'use strict';

/**
 * Entregable 2 de ventas (pedidos, crédito y reservas). Ver la ficha `servicios/sales-service.md` de la bóveda y IMPLEMENTATION.md.
 *
 * - sales_orders: el pedido. Numeración `PED-AAAA-NNNNNN` con la tabla `sequences` (doc_type `order`). El cliente se congela en
 *   `customer_snapshot` como en la cotización. `credit_check` guarda con qué cupo, saldo y comprometido se confirmó; `stock_info` qué
 *   apartó inventario. `quote_id` enlaza la cotización de la que salió (una cotización tiene un solo pedido vigente: lo decide el caso
 *   de uso bajo el bloqueo de la cotización, no un índice único, porque un pedido anulado deja crear otro).
 * - sales_order_lines: las mismas columnas que quote_lines (mismo cálculo que billing) más `quantity_reserved`. Los despachos y la
 *   factura (entregables 3 y 4) añadirán `quantity_dispatched` y `quantity_invoiced`.
 * - customer_credit_locks: una fila por cliente que se bloquea con FOR UPDATE al confirmar: dos confirmaciones del mismo cliente se
 *   hacen en fila y la segunda ve comprometida la primera.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('sales_orders', {
      id: { type: Sequelize.CHAR(36), primaryKey: true },
      organization_id: { type: Sequelize.CHAR(36), allowNull: false },
      number: { type: Sequelize.STRING(30), allowNull: false },
      status: { type: Sequelize.STRING(20), allowNull: false },
      quote_id: { type: Sequelize.CHAR(36), allowNull: true },
      quote_number: { type: Sequelize.STRING(40), allowNull: true },
      customer_id: { type: Sequelize.CHAR(36), allowNull: false },
      customer_snapshot: { type: Sequelize.JSON, allowNull: false },
      establishment_id: { type: Sequelize.CHAR(36), allowNull: true },
      warehouse_id: { type: Sequelize.CHAR(36), allowNull: true },
      issue_date: { type: Sequelize.DATEONLY, allowNull: false },
      promised_date: { type: Sequelize.DATEONLY, allowNull: true },
      delivery_address: { type: Sequelize.STRING(500), allowNull: true },
      currency: { type: Sequelize.CHAR(3), allowNull: false, defaultValue: 'USD' },
      country_code: { type: Sequelize.CHAR(2), allowNull: false, defaultValue: 'EC' },
      notes: { type: Sequelize.TEXT, allowNull: true },
      subtotal_cents: { type: Sequelize.BIGINT, allowNull: false, defaultValue: 0 },
      discount_cents: { type: Sequelize.BIGINT, allowNull: false, defaultValue: 0 },
      tax_cents: { type: Sequelize.BIGINT, allowNull: false, defaultValue: 0 },
      total_cents: { type: Sequelize.BIGINT, allowNull: false, defaultValue: 0 },
      tax_totals: { type: Sequelize.JSON, allowNull: false },
      credit_check: { type: Sequelize.JSON, allowNull: true },
      credit_override_by: { type: Sequelize.CHAR(36), allowNull: true },
      credit_override_reason: { type: Sequelize.STRING(500), allowNull: true },
      stock_info: { type: Sequelize.JSON, allowNull: true },
      created_by: { type: Sequelize.CHAR(36), allowNull: false },
      confirmed_at: { type: Sequelize.DATE, allowNull: true },
      confirmed_by: { type: Sequelize.CHAR(36), allowNull: true },
      cancelled_at: { type: Sequelize.DATE, allowNull: true },
      cancelled_by: { type: Sequelize.CHAR(36), allowNull: true },
      cancel_reason: { type: Sequelize.STRING(500), allowNull: true },
      closed_at: { type: Sequelize.DATE, allowNull: true },
      closed_by: { type: Sequelize.CHAR(36), allowNull: true },
      close_reason: { type: Sequelize.STRING(500), allowNull: true },
      row_version: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 1 },
      created_at: { type: Sequelize.DATE, allowNull: false },
      updated_at: { type: Sequelize.DATE, allowNull: false },
    });
    await queryInterface.addIndex('sales_orders', ['organization_id', 'number'], { unique: true, name: 'sales_orders_org_number' });
    await queryInterface.addIndex('sales_orders', ['organization_id', 'status', 'issue_date'], { name: 'sales_orders_org_status_date' });
    // Lo comprometido de un cliente (pedidos confirmados) se suma en cada confirmación.
    await queryInterface.addIndex('sales_orders', ['organization_id', 'customer_id', 'status'], { name: 'sales_orders_org_customer_status' });
    await queryInterface.addIndex('sales_orders', ['organization_id', 'quote_id'], { name: 'sales_orders_org_quote' });

    await queryInterface.createTable('sales_order_lines', {
      id: { type: Sequelize.CHAR(36), primaryKey: true },
      order_id: {
        type: Sequelize.CHAR(36),
        allowNull: false,
        references: { model: 'sales_orders', key: 'id' },
        onDelete: 'CASCADE',
      },
      position: { type: Sequelize.INTEGER, allowNull: false },
      product_id: { type: Sequelize.CHAR(36), allowNull: false },
      product_name: { type: Sequelize.STRING(255), allowNull: false },
      sku: { type: Sequelize.STRING(100), allowNull: true },
      description: { type: Sequelize.STRING(500), allowNull: false },
      quantity: { type: Sequelize.DECIMAL(18, 6), allowNull: false },
      quantity_reserved: { type: Sequelize.DECIMAL(18, 6), allowNull: false, defaultValue: 0 },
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
    await queryInterface.addIndex('sales_order_lines', ['order_id', 'position'], { name: 'sales_order_lines_order_position' });

    await queryInterface.createTable('customer_credit_locks', {
      organization_id: { type: Sequelize.CHAR(36), primaryKey: true },
      customer_id: { type: Sequelize.CHAR(36), primaryKey: true },
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('customer_credit_locks');
    await queryInterface.dropTable('sales_order_lines');
    await queryInterface.dropTable('sales_orders');
  },
};
