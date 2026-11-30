export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const clientId = process.env.CAKTO_CLIENT_ID || "";
  const clientSecret = process.env.CAKTO_CLIENT_SECRET || "";

  if (!clientId || !clientSecret) {
    return res.status(500).json({
      error: "Variaveis CAKTO_CLIENT_ID e CAKTO_CLIENT_SECRET nao configuradas na Vercel."
    });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const amount = Number(body.amount || 29.90);
    const customer = body.customer || {};

    // Tentativa de autenticacao OAuth / Client Credentials na Cakto API
    const tokenResp = await fetch("https://api.cakto.com.br/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "client_credentials",
        client_id: clientId,
        client_secret: clientSecret
      })
    });

    let accessToken = "";
    if (tokenResp.ok) {
      const tokenData = await tokenResp.json();
      accessToken = tokenData.access_token || tokenData.token || "";
    }

    // Tentativa de criacao de cobranca PIX na Cakto API
    if (accessToken) {
      const chargeResp = await fetch("https://api.cakto.com.br/v1/charges", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${accessToken}`
        },
        body: JSON.stringify({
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
            items: body.itemsSummary || "Árvore de Natal 2,10m"
          }
        })
      });

      if (chargeResp.ok) {
        const chargeData = await chargeResp.json();
        const pixCode =
          chargeData.pix_code ||
          chargeData.pixCopiaECola ||
          chargeData.br_code ||
          chargeData.copia_e_cola ||
          (chargeData.pix && (chargeData.pix.code || chargeData.pix.copy_paste)) ||
          "";

        if (pixCode) {
          return res.status(200).json({
            ok: true,
            pixCode,
            raw: chargeData
          });
        }
      }
    }

    return res.status(200).json({
      ok: false,
      message: "Credenciais recebidas na Vercel. Confira o endpoint exato na Documentacao da Cakto API se precisar ajustar a rota."
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err && err.message ? err.message : "Erro interno na funcao Cakto"
    });
  }
}
