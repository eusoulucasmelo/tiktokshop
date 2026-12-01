export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const expectedSecret = process.env.CAKTO_WEBHOOK_SECRET || "";

    if (expectedSecret && body.secret && body.secret !== expectedSecret) {
      return res.status(401).json({ ok: false, error: "Invalid webhook secret" });
    }

    const event = body.event || "unknown";
    const items = Array.isArray(body.data) ? body.data : (body.data ? [body.data] : []);

    const summary = items.map((item) => ({
      id: item.id || null,
      refId: item.refId || null,
      status: item.status || null,
      offerType: item.offer_type || null,
      amount: item.amount ?? item.baseAmount ?? null,
      paymentMethod: item.paymentMethod || item.paymentMethodName || null,
      productName: item.product && item.product.name ? item.product.name : null,
      customerEmail: item.customer && item.customer.email ? item.customer.email : null
    }));

    return res.status(200).json({
      ok: true,
      event,
      receivedCount: summary.length,
      orders: summary
    });
  } catch (err) {
    return res.status(400).json({
      ok: false,
      error: err && err.message ? err.message : "Invalid JSON payload"
    });
  }
}
