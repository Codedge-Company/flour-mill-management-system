// models/SystemConfig.js
// Small key/value store for system-wide settings (e.g. pos.allowNegativeStock).
const mongoose = require('mongoose');

const systemConfigSchema = new mongoose.Schema(
  {
    key:        { type: String, required: true, unique: true, trim: true },
    value:      { type: mongoose.Schema.Types.Mixed, default: null },
    updated_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('SystemConfig', systemConfigSchema);
