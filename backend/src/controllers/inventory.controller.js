const inventoryService = require('../services/inventory.service');

exports.getAllInventory = async (req, res, next) => { try { res.json({ success: true, data: await inventoryService.getAll() }); } catch (e) { next(e); } };
exports.getInventoryByPackType = async (req, res, next) => { try { res.json({ success: true, data: await inventoryService.getByPackType(req.params.pack_type_id) }); } catch (e) { next(e); } };
exports.createInventory = async (req, res, next) => { try { res.status(201).json({ success: true, data: await inventoryService.create(req.body) }); } catch (e) { next(e); } };
exports.updateInventory = async (req, res, next) => {
    try {
        const userId = req.user?._id ?? req.user?.id;
        res.json({
            success: true,
            data: await inventoryService.update(req.params.pack_type_id, req.body, userId)
        });
    } catch (e) { next(e); }
};
exports.deleteInventory = async (req, res, next) => { try { await inventoryService.remove(req.params.pack_type_id); res.json({ success: true, message: 'Inventory record deleted' }); } catch (e) { next(e); } };
exports.getStockLog = async (req, res, next) => {
    try {
        const StockLog = require('../models/StockLog');
        const q = {};
        if (req.query.pack_type_id) q.pack_type_id = req.query.pack_type_id;
        const limit = Math.min(Number(req.query.limit) || 100, 500);
        const rows = await StockLog.find(q).sort({ created_at: -1 }).limit(limit)
            .populate('pack_type_id', 'pack_name weight_kg').populate('user_id', 'full_name username').lean();
        res.json({ success: true, data: rows });
    } catch (e) { next(e); }
};
