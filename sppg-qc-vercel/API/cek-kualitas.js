export default async function handler(req, res) {
  const GEMINI_KEY = process.env.GEMINI_API_KEY;
  const SCRIPT_URL = process.env.GOOGLE_SCRIPT_URL;

  if (!GEMINI_KEY || !SCRIPT_URL) {
    return res.status(500).json({ detail: "GEMINI_API_KEY atau GOOGLE_SCRIPT_URL belum diatur di Vercel." });
  }

  // Ambil riwayat dari Google Sheets
  if (req.method === "GET") {
    try {
      const r = await fetch(SCRIPT_URL, { redirect: "follow" });
      const data = await r.json();
      return res.status(200).json(data);
    } catch (e) {
      return res.status(200).json([]);
    }
  }

  if (req.method !== "POST") {
    return res.status(405).json({ detail: "Method tidak diizinkan." });
  }

  try {
    const { kategori, supplier, bau_normal, tekstur_normal, fotoBase64 } = req.body;
    const katValid = ["sayur", "daging", "nabati", "buah", "karbohidrat"];
    if (!katValid.includes(kategori) || !fotoBase64) {
      return res.status(400).json({ detail: "Data kategori atau foto tidak lengkap." });
    }

    const prompt = `
Anda adalah Ahli Gizi & QC Pangan SPPG. Evaluasi foto bahan baku kategori [${kategori.toUpperCase()}] ini secara ketat:
- SAYUR: kesegaran daun, warna kuning/cokelat, layu, lendir, lubang ulat/hama.
- DAGING/IKAN: warna cerah alami vs pucat/keabuan/kehijauan, lendir berlebih, memar, mata keruh/insang pucat (ikan).
- NABATI (Tempe/Tahu/Kacang): kapang putih merata vs spora hitam/abu-abu, tahu menguning/berlendir, kacang berjamur/berkutu.
- BUAH: tingkat kematangan, memar, kulit keriput, bercak jamur, busuk basah.
- KARBOHIDRAT (Beras/Kentang/Jagung/Umbi): kutu beras, kerikil/kotoran, butir patah/menir berlebih, warna kusam/menguning, jamur; untuk kentang/umbi cek tunas, kulit kehijauan, atau busuk lunak.
`;

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{
            parts: [
              { inline_data: { mime_type: "image/jpeg", data: fotoBase64 } },
              { text: prompt }
            ]
          }],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: "application/json",
            responseSchema: {
              type: "OBJECT",
              properties: {
                bahan_terdeteksi: { type: "STRING" },
                status_visual: { type: "STRING", enum: ["LOLOS", "PERLU SORTIR", "TOLAK"] },
                skor_kesegaran: { type: "INTEGER" },
                temuan_visual: { type: "ARRAY", items: { type: "STRING" } },
                tindakan_staf: { type: "STRING" }
              },
              required: ["bahan_terdeteksi", "status_visual", "skor_kesegaran", "temuan_visual", "tindakan_staf"]
            }
          }
        })
      }
    );

    const geminiJson = await geminiRes.json();
    if (!geminiRes.ok) {
      return res.status(500).json({ detail: geminiJson.error?.message || "Gagal memanggil Gemini API." });
    }

    const hasilAI = JSON.parse(geminiJson.candidates[0].content.parts[0].text);
    let statusFinal = hasilAI.status_visual;
    const temuan = [...hasilAI.temuan_visual];
    let tindakan = hasilAI.tindakan_staf;

    if (!bau_normal || !tekstur_normal) {
      statusFinal = "TOLAK";
      if (!bau_normal) temuan.unshift("VERIFIKASI STAF: Tercium bau apek/asam/busuk menyimpang.");
      if (!tekstur_normal) temuan.unshift("VERIFIKASI STAF: Kondisi fisik tidak normal (berlendir/lembap/berkutu/lembek).");
      tindakan = "DITOLAK MUTLAK (Gagal uji bau/kondisi fisik). Pisahkan bahan dan kembalikan ke supplier.";
    }

    const payloadSheet = {
      supplier: (supplier || "Umum").trim(),
      kategori,
      bahan_terdeteksi: hasilAI.bahan_terdeteksi,
      skor_kesegaran: hasilAI.skor_kesegaran,
      bau_normal,
      tekstur_normal,
      status: statusFinal,
      temuan_visual: temuan,
      tindakan_staf: tindakan,
      fotoBase64
    };

    const sheetRes = await fetch(SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payloadSheet),
      redirect: "follow"
    });
    const sheetData = await sheetRes.json();

    return res.status(200).json({
      ...payloadSheet,
      link_foto: sheetData.link_foto || ""
    });
  } catch (err) {
    return res.status(500).json({ detail: "Terjadi kesalahan server: " + err.message });
  }
}