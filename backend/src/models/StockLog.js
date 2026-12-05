// models/StockLog.js
// Audit trail of every change to packed-product stock (Inventory.stock_qty):
// sales, cancellations, orders, manual add/set. Used for tracing only, never for
// calculations. (The older StockMovement model belongs to the daily sheet.)
const mongoose = require('mongoose');

const stockLogSchema = new mongoose.Schema(
  {
    pack_type_id: { type: mongoose.Schema.Types.ObjectId, ref: 'PackType', required: true },
    type: {
      type: String,
      enum: ['sale', 'sale_edit', 'sale_cancel', 'sale_delete', 'order_complete', 'sale_request',
             'manual_add', 'manual_set'],
      required: true,
    },
    qty_change:   { type: Number, required: true },
    stock_before: { type: Number, required: true },
    stock_after:  { type: Number, required: true },
    ref_type:     { type: String, default: null },   // 'Sale' | 'Order' | 'SaleRequest' | null
    ref_id:       { type: mongoose.Schema.Types.ObjectId, default: null },
    ref_no:       { type: String, default: '' },
    note:         { type: String, default: '' },
    user_id:      { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: false } }
);

stockLogSchema.index({ pack_type_id: 1, created_at: -1 });
stockLogSchema.index({ ref_id: 1 });

module.exports = mongoose.model('StockLog', stockLogSchema);
