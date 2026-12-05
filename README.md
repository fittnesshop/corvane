# Corvane backend

Node.js 22.13+ needed (uses the built-in SQLite, nothing to compile).

    npm install
    cp .env.example .env     # fill it in
    npm start                # site + API at http://localhost:3000

## What happens on an order
1. The site sends POST /api/orders. The server recomputes the price from its own list (client prices are ignored).
2. The order is saved in corvane.db (SQLite).
3. You get an e-mail (name, phone, address, items, total) and, if WEBHOOK_URL is set, a webhook POST.

## API
- POST /api/orders          public. Body: {name, phone, addr, items:[{id,q}]}
- GET  /api/orders          admin. Header: Authorization: Bearer ADMIN_KEY. Optional ?status=new
- PATCH /api/orders/:no     admin. Body: {status?, paid?}  status: new|confirmed|shipped|delivered|cancelled

## Webhook
POST JSON {event:"order.created", order:{...}} with header X-Corvane-Signature: sha256=<HMAC-SHA256 of the raw body with WEBHOOK_SECRET>. Verify it before trusting the call.

## Products
Edit PRODUCTS in server.js and the list P in public/index.html (same order = same id).

## Before going live
Put it on a server with HTTPS (a small VPS, Render or Railway). Back up corvane.db.
