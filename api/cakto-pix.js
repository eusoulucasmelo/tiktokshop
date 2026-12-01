export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const clientId = process.env.CAKTO_CLIENT_ID || "MDPWWGgB93N4IL7DzV3Ja57vh3rtyKl1j863dNlS";
  const clientSecret = process.env.CAKTO_CLIENT_SECRET || "xVCS2zGU6KnU4kj4VX4GwDQKsoOGgLXjOFIETlqVGuROc5BHAr4ixrwUwgcAJGYLkvNRC87ttEwh2FVNearwyFJX383WPFv0d4hIx1wlL6zS4IuD6mB0p9nYxIzkKzba";

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const amount = Number(body.amount || 29.90);
    const customer = body.customer || {};

    const tokenResp = await fetch("https://api.cakto.com.br/public_api/token/", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `client_id=${encodeURIComponent(clientId)}&client_secret=${encodeURIComponent(clientSecret)}`
    });

    const tokenData = await tokenResp.json().catch(() => ({}));
    const accessToken = tokenData.access_token || "";

    if (!accessToken) {
      return res.status(200).json({
        ok: false,
        hasToken: false,
        tokenError: tokenData
      });
    }

    const chargeUrls = [
      "https://api.cakto.com.br/public_api/payments/pix/",
      "https://api.cakto.com.br/public_api/payments/",
      "https://api.cakto.com.br/public_api/charges/",
      "https://api.cakto.com.br/public_api/orders/"
    ];

    const payload = {
      payment_method: "pix",
      method: "pix",
      amount: Number(amount.toFixed(2)),
      value: Number(amount.toFixed(2)),
      customer: {
        name: customer.fullName || "Cliente Loja",
        email: customer.email || "cliente@loja.com",
        phone: customer.phone || "",
        cpf: customer.cpf || ""
      },
      description: body.itemsSummary || "Pedido Economize Brasil"
    };

    const debugErrors = [];
    for (const endpoint of chargeUrls) {
      try {
        const resp = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${accessToken}`
          },
          body: JSON.stringify(payload)
        });

        const text = await resp.text();
        let data = {};
        try { data = JSON.parse(text); } catch (_) {}

        if (resp.ok && data) {
          const pixCode =
            data.pix_code ||
            data.pixCopiaECola ||
            data.br_code ||
            data.copia_e_cola ||
            data.emv ||
            data.qr_code_text ||
            data.qrcode ||
            (data.pix && (data.pix.code || data.pix.copy_paste || data.pix.emv || data.pix.qr_code || data.pix.qrcode)) ||
            (data.payment && (data.payment.pix_code || data.payment.br_code || data.payment.emv)) ||
            (data.data && (data.data.pix_code || data.data.pixCopiaECola || data.data.copia_e_cola)) ||
            "";

          if (pixCode) {
            return res.status(200).json({
              ok: true,
              pixCode,
              endpointUsed: endpoint,
              raw: data
            });
          }
        }
        debugErrors.push({ endpoint, status: resp.status, body: data || text.slice(0, 300) });
      } catch (e) {
        debugErrors.push({ endpoint, error: e.message });
      }
    }

    return res.status(200).json({
      ok: false,
      hasToken: true,
      debugErrors
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err && err.message ? err.message : "Erro interno na funcao Cakto"
    });
  }
}
