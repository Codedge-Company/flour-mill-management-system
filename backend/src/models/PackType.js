const mongoose = require('mongoose');

const packTypeSchema = new mongoose.Schema({
    pack_name: { type: String, required: true, unique: true },
    weight_kg: { type: Number, required: true },
    is_active: { type: Boolean, default: true },
    // Product group, e.g. "WHITE FLOUR". Sizes with the same product_name share customer price rules. Empty = no group.
    product_name: { type: String, default: '', trim: true },
});

module.exports = mongoose.model('PackType', packTypeSchema);