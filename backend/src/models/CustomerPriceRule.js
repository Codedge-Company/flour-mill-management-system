const mongoose = require('mongoose');

const customerPriceRuleSchema = new mongoose.Schema({
    customer_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true },
    pack_type_id: { type: mongoose.Schema.Types.ObjectId, ref: 'PackType', required: true },
    unit_sell_price: { type: Number, required: true },
    effective_from: { type: Date, default: Date.now },
    is_active: { type: Boolean, default: true },
    // 'manual' = typed by hand (never changed by the price formula)
    // 'auto'   = worked out from a 1KG price by the price formula
    // Old rules without this field are treated as manual.
    source: { type: String, enum: ['manual', 'auto'], default: 'manual' },
    // 1KG price this rule was worked out from (4 decimals), only for auto rules
    base_1kg_price: { type: Number, default: null },
});

customerPriceRuleSchema.index({ customer_id: 1, pack_type_id: 1 });

// Safe model export: Reuse if already compiled, otherwise create new
const CustomerPriceRule = mongoose.models.CustomerPriceRule || mongoose.model('CustomerPriceRule', customerPriceRuleSchema);

module.exports = CustomerPriceRule;