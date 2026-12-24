// Quick check of the price formula (no database needed):  node backend\src\scripts\pricing-check.js
// Extras used: 1kg +0, 5kg +4, 10kg +3, 25kg +0
const p = require('../services/customerPricing.service');
const S = { roundWhole: true, autoCalculate: true, extras: { 1: 0, 5: 4, 10: 3, 25: 0 } };
let bad = 0;
const eq = (name, got, want) => { const ok = got === want; if (!ok) bad++; console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : `got ${got}, want ${want}`); };

eq('1KG 120 -> 5kg',  p.packPriceFromBase(120, 5, S), 620);
eq('1KG 120 -> 10kg', p.packPriceFromBase(120, 10, S), 1230);
eq('1KG 120 -> 25kg', p.packPriceFromBase(120, 25, S), 3000);
const base = p.baseFromPackPrice(3100, 25, S);
eq('25kg 3100 -> 1KG', base, 124);
eq('then 1kg', p.packPriceFromBase(base, 1, S), 124);
eq('then 5kg', p.packPriceFromBase(base, 5, S), 640);
eq('then 10kg', p.packPriceFromBase(base, 10, S), 1270);
eq('400g = 0.4kg', p.gramsToKg(400), 0.4);
eq('1KG 4 decimals', p.baseFromPackPrice(1000, 3, { extras: {} }), 333.3333);
console.log(bad ? `${bad} FAILED` : 'ALL OK');
process.exit(bad ? 1 : 0);
