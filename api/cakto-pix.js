export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const clientId = process.env.CAKTO_CLIENT_ID || "";
  const clientSecret = process.env.CAKTO_CLIENT_SECRET || "";

  if (!clientId || !clientSecret) {
    return res.status(500).json({
      ok: false,
      error: "Variaveis CAKTO_CLIENT_ID e CAKTO_CLIENT_SECRET nao configuradas na Vercel."
    });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const amount = Number(body.amount || 29.90);
    const customer = body.customer || {};

    const tokenUrls = [
      "https://api.cakto.com.br/public_api/oauth/token/",
      "https://api.cakto.com.br/public_api/token/",
      "https://api.cakto.com.br/oauth/token"
    ];

    let accessToken = "";
    for (const url of tokenUrls) {
      try {
        const resp = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            grant_type: "client_credentials",
            client_id: clientId,
            client_secret: clientSecret
          })
        });
        if (resp.ok) {
          const data = await resp.json();
          accessToken = data.access_token || data.token || (data.data && data.data.access_token) || "";
          if (accessToken) break;
        }
      } catch (_) {}
    }

    const chargeUrls = [
      "https://api.cakto.com.br/public_api/orders/",
      "https://api.cakto.com.br/public_api/charges/",
      "https://api.cakto.com.br/public_api/pix/"
    ];

    const payload = {
      payment_method: "pix",
      amount: Number(amount.toFixed(2)),
      customer: {
        name: customer.fullName || "",
        email: customer.email || "",
        phone: customer.phone || "",
        cpf: customer.cpf || ""
      },
      metadata: {
        store: "Economize Brasil",
        items: body.itemsSummary || "Pedido Loja"
      }
    };

    for (const endpoint of chargeUrls) {
      try {
        const resp = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(accessToken ? { "Authorization": `Bearer ${accessToken}` } : {})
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
            (data.pix && (data.pix.code || data.pix.copy_paste || data.pix.emv || data.pix.qr_code)) ||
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
      } catch (_) {}
    }

    return res.status(200).json({
      ok: false,
      hasToken: Boolean(accessToken),
      message: "Nenhuma das rotas candidatas retornou codigo PIX. Confira o endpoint exato de criacao de cobranca/pedido PIX na Referencia da API da Cakto."
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err && err.message ? err.message : "Erro interno na funcao Cakto"
    });
  }
}
