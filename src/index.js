import P from "pino";
import express from "express";
import fetch from "node-fetch";
import QRCode from "qrcode";
import dotenv from "dotenv";

import makeWASocket, {
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  Browsers
} from "baileys";

dotenv.config();

const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

const PORT = process.env.PORT || 10000;

// chave em memória para facilidade no Render; também aceita ENV
let GEMINI_KEY = process.env.GEMINI_API_KEY || null;
let LAST_QR = null;

async function callGemini(prompt) {
  if (!GEMINI_KEY) {
    return "⚠️ Defina sua GEMINI_API_KEY em /setup antes de usar a IA.";
  }

  const url =
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=" +
    encodeURIComponent(GEMINI_KEY);

  const body = {
    contents: [
      {
        parts: [{ text: prompt }]
      }
    ]
  };

  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const j = await r.json();
    const parts = j?.candidates?.[0]?.content?.parts;
    const text = Array.isArray(parts) ? parts.map(p => p.text).filter(Boolean).join("\n") : "";
    return text || "A IA não respondeu (verifique a chave ou limite de uso).";
  } catch (err) {
    return "Erro ao chamar Gemini: " + (err?.message || String(err));
  }
}

async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState("./session");
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger: P({ level: "silent" }),
    browser: Browsers.macOS("Chrome"),
    printQRInTerminal: false
  });

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", ({ qr, connection }) => {
    if (qr) {
      LAST_QR = qr;
      console.log("QR pronto. Abra /qr no navegador.");
    }
    if (connection === "open") {
      console.log("✅ WhatsApp conectado.");
    }
    if (connection === "close") {
      console.warn("Conexão fechada. Reiniciando em 3s…");
      setTimeout(() => startBot().catch(console.error), 3000);
    }
  });

  sock.ev.on("messages.upsert", async (evt) => {
    const msg = evt.messages?.[0];
    if (!msg?.message || msg.key.fromMe) return;

    const from = msg.key.remoteJid;
    const text =
      msg.message.conversation ||
      msg.message.extendedTextMessage?.text ||
      "";

    if (!text) return;

    const reply = GEMINI_KEY ? await callGemini(text) : "Recebi: " + text;
    await sock.sendMessage(from, { text: reply });
  });
}

app.get("/", (req, res) => {
  res.send(
    "OK • Use /setup para colar a GEMINI_API_KEY e /qr para escanear o WhatsApp."
  );
});

app.get("/setup", (req, res) => {
  res.type("html").send(`
    <form method="POST" style="font-family:sans-serif;max-width:520px;margin:40px auto">
      <h2>Defina sua <code>GEMINI_API_KEY</code></h2>
      <input name="key" style="width:100%;padding:10px" placeholder="AIza..." />
      <button style="margin-top:10px;padding:10px 16px">Salvar</button>
      <p style="opacity:.7">Depois de salvar, abra <a href="/qr">/qr</a> e escaneie o código.</p>
    </form>
  `);
});

app.post("/setup", (req, res) => {
  const key = (req.body?.key || "").trim();
  if (!key) return res.status(400).send("Chave ausente.");
  GEMINI_KEY = key;
  res.type("html").send(`✅ Chave salva! Agora abra <a href="/qr">/qr</a>.`);
});

app.get("/qr", async (req, res) => {
  if (!LAST_QR) return res.status(404).send("QR ainda não gerado. Aguarde alguns segundos e atualize.");
  const dataUrl = await QRCode.toDataURL(LAST_QR);
  res.type("html").send(`
    <div style="display:grid;place-items:center;height:100vh;font-family:sans-serif">
      <div>
        <h2>Escaneie no WhatsApp</h2>
        <img src="${dataUrl}" style="width:320px;height:320px"/>
        <p style="opacity:.7">WhatsApp → Dispositivos conectados → Conectar</p>
      </div>
    </div>
  `);
});

app.get("/ping", (req, res) => res.send("pong"));

app.listen(PORT, () => {
  console.log("HTTP ok na porta", PORT);
  startBot().catch((e) => console.error("Erro ao iniciar bot:", e));
});
