const mongoose = require('mongoose');

const customerSchema = new mongoose.Schema({
  customer_code: { type: String, required: true, unique: true },
  name:          { type: String, required: true, maxlength: 150 },
  phone:         { type: String },
  address:       { type: String },
  notes:         { type: String },
  // Walk-in / default retail customer: never gets special price rules from the POS
  is_walk_in:    { type: Boolean, default: false },
}, { timestamps: { createdAt: 'created_at', updatedAt: false } });

module.exports = mongoose.model('Customer', customerSchema);