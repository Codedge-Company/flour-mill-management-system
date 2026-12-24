# Customer special prices from the POS

## What is in this zip (same folder structure as the project)
Backend: PackType.product_name, Customer.is_walk_in, CustomerPriceRule.source + base_1kg_price,
services/customerPricing.service.js (the price formula), /api/pricing routes, sales.controller.js
(save_price flag), pages.js (new Page Access item "Save customer prices from POS").
Frontend: price question dialog (New Sale + Edit Sale), Settings -> Customer Prices, walk-in checkbox on the
customer form.

## Install (Windows CMD, in the project root)
    tar -xf price-feature.zip
    cd backend
    node src\scripts\pricing-check.js
    cd ..

Then start the backend as usual. Frontend: rebuild (build-installer.bat for the exe). No new npm packages.

## VPS
    cd ~/<project folder>
    git pull    (or copy the files)
    pm2 restart flour-backend
Then rebuild/deploy the frontend.

## Set up (once, as admin)
1. Settings -> Customer Prices -> Product groups: give the sizes of one product the same name
   (WHITE FLOUR for 1kg, 5kg, 10kg, 25kg). Packs with no name never get automatic prices. Save.
2. Settings -> Customer Prices -> Price formula: type the extra per kg for each size, choose
   Auto calculate and Round, Save.
3. Settings -> Page Access: tick "Save customer prices from POS" for the roles that may use it
   (admin always has it).
4. Customers -> edit the walk-in / retail customer -> tick "Walk-in / default retail customer".

## Test
1. New Sale -> pick a named customer -> add WHITE FLOUR 25kg -> change the price (e.g. 3,100) -> Save.
2. The question "Save this as <customer>'s price?" opens. Choose "Save bill + 1 price".
3. The bill saves and the message shows the customer's prices (1kg 124, 5kg 640, 10kg 1,270, 25kg 3,100
   with extras 1kg +0, 5kg +4, 10kg +3, 25kg +0).
4. New Sale again for the same customer: the new prices show.
5. A price typed on Customers -> Price Rules stays as it is ("manual") when another size is edited.
6. Walk-in customer, or a user without the access: no question, the sale saves normally.
