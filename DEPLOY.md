# Dot matrix invoice (Epson LQ-310)

Files in this zip are copied over the same paths in the project.

Backend
- backend/package.json            -> new dependency "@napi-rs/canvas" (run `npm install` in backend)
- backend/src/services/dotInvoice.service.js   (new)
- backend/src/assets/fonts/*.ttf  (new, Noto Sans Sinhala + Latin, SIL OFL)
- backend/src/controllers/sales.controller.js  (5 new handlers at the bottom)
- backend/src/routes/sales.routes.js           (5 new routes)

Frontend
- core/services/dot-matrix.service.ts (new)
- features/settings/dot-matrix-settings/*  (new)
- features/settings/page-permissions/page-permissions.component.{ts,html} (embeds the card)
- features/sales/sale-list/sale-list.component.ts (Print Invoice -> dot matrix when enabled)

Endpoints (login required, same as reprint-invoice)
- GET  /api/sales/dot-matrix/printers
- POST /api/sales/dot-matrix/test-preview | test-print
- POST /api/sales/:id/dot-preview | dot-print
- GET/PUT/DELETE /api/sales/dot-matrix/logo (PUT/DELETE admin only)
Body: { printerName, paper:{preset,widthMm,heightMm}, offsetXmm, offsetYmm }
Printing works only on Windows (PowerShell). On the VPS it returns 400.
Preview works everywhere.
