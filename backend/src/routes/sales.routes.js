const express = require('express');
const router = express.Router();
const salesController = require('../controllers/sales.controller');
const { authenticate } = require('../middlewares/auth.middleware');
const { authorizeRole } = require('../middlewares/role.middleware');
router.get('/invoices/:token', salesController.downloadInvoiceByToken);
router.use(authenticate);

// Dot matrix invoice (must stay above '/:id')
router.get('/dot-matrix/printers', salesController.getDotPrinters);
router.post('/dot-matrix/test-print', salesController.printDotTest);
router.post('/dot-matrix/test-preview', salesController.previewDotTest);
router.get('/dot-matrix/logo', salesController.getDotLogo);
router.put('/dot-matrix/logo', authorizeRole('ADMIN'), salesController.saveDotLogo);
router.delete('/dot-matrix/logo', authorizeRole('ADMIN'), salesController.deleteDotLogo);

router.get('/', salesController.getAllSales);
router.get('/:id', salesController.getSaleById);
router.post('/', salesController.createSale);
router.patch('/:id', salesController.updateSale);
router.patch('/:id/cancel', authorizeRole('ADMIN'), salesController.cancelSale);
router.patch('/:id/mark-paid', authorizeRole('ADMIN'), salesController.markAsPaid);
router.delete('/:id', authorizeRole('ADMIN'), salesController.deleteSale);
router.post('/:id/reprint-receipt', salesController.reprintReceipt);
router.post('/:id/reprint-invoice', salesController.reprintInvoice);
router.post('/:id/dot-print', salesController.printDotInvoice);
router.post('/:id/dot-preview', salesController.previewDotInvoice);
router.post('/:id/print-storeroom', salesController.printStoreRoomReceipt);   
router.post('/:id/print-delivery', salesController.printDeliveryNote); 

module.exports = router;