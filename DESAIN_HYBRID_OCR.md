# Desain Arsitektur: Hybrid Lokal + Cloud (OCR Rekening Koran & Chat AI)

**Versi:** 2 · 2026-12-01 (revisi dari versi 2026-04-08)
**Target deploy:** server lokal kantor, bukan lagi VPS
**Keputusan:** **hybrid**. Pekerjaan berat dan data sensitif diproses di GPU lokal, sedangkan penalaran pajak memakai API Claude/OpenAI.

---

## 0. Apa yang berubah dari versi 1

| Topik | Versi 1 (April) | Versi 2 (sekarang) |
|---|---|---|
| Server | VPS tanpa GPU | PC lokal: i7, RAM 16 GB, RTX 3050 6 GB, SSD 1 TB |
| Urutan pipeline | Heuristik dulu → LLM jika gagal | Kode saat ini **LLM-first** (semua halaman ke Claude Haiku/GPT-4.1-mini). V2 mengembalikan urutan ke **deterministik dulu**, lalu naik bertahap. |
| OCR PDF scan | pytesseract (rencana) | **PaddleOCR di GPU**, Tesseract sebagai cadangan CPU. Belum ada di kode. |
| LLM structuring | Cloud saja | **LLM lokal (Ollama) dulu**, cloud hanya untuk halaman yang gagal validasi |
| Sinyal kualitas | Fill rate (≥ 60–70% baris punya tanggal + nominal) | **Cek saldo berjalan per baris** (saldo sebelumnya + kredit − debit = saldo), fill rate jadi sinyal kedua |
| Eksekusi | Request sinkron sampai 290 dtk | **Job antrean di latar** + polling progres (sekaligus menutup temuan audit #8) |
| Privasi | Seluruh teks rekening dikirim ke cloud | Default: data rekening **tidak keluar** dari server, kecuali halaman yang di-eskalasi (bisa dimatikan) |

---

## 1. Anggaran hardware

RTX 3050 6 GB adalah batas yang menentukan desain ini. Aturan utamanya: **hanya satu beban GPU dalam satu waktu.**

| Komponen | VRAM | RAM | Catatan |
|---|---|---|---|
| PaddleOCR (deteksi + rekognisi) | ~1,5–2,5 GB | ~1,5 GB | Aktif hanya selama halaman scan diproses |
| Qwen2.5 7B Instruct Q4_K_M (Ollama) | ~5–5,5 GB (konteks 8k) | ~1 GB | Hampir memenuhi VRAM, jadi **tidak bisa bersamaan dengan OCR** |
| Embedding bge-m3 (opsional, untuk RAG) | ~1,2 GB | – | Bisa jalan di CPU kalau GPU sedang dipakai |
| PostgreSQL + FastAPI + Next.js + Redis | – | ~3–4 GB | |
| OS + cache | – | ~3 GB | |

Kesimpulan:
- **RAM 16 GB cukup tapi mepet.** Upgrade ke 32 GB adalah investasi termurah dengan dampak paling besar.
- Model kelas 13B ke atas, atau model vision 7B (misalnya Qwen2.5-VL 7B), **tidak realistis** di 6 GB.
- Setel Ollama: `OLLAMA_MAX_LOADED_MODELS=1`, `OLLAMA_NUM_PARALLEL=1`, `OLLAMA_KEEP_ALIVE=2m`.

> Semua angka VRAM dan kecepatan di dokumen ini adalah **perkiraan**. Wajib di-benchmark di mesin asli (lihat §8) sebelum ambang dan timeout dikunci.

---

## 2. Pembagian kerja: lokal vs cloud

| Tugas | Dijalankan di | Alasan |
|---|---|---|
| **Chat AI pajak** (jawaban regulasi, hitungan PPh/PPN) | **Cloud**: Claude Sonnet (default), GPT-4.1 (cadangan otomatis) | Model 7B lokal jauh lebih lemah dalam penalaran regulasi dan lebih sering mengarang pasal. Ini fitur inti, jadi kualitas lebih penting. |
| Judul percakapan otomatis | **Lokal** (Qwen 7B) | Tugas ringan, hemat biaya API |
| Deteksi tipe PDF, ekstraksi tabel native | **Lokal** (pdfplumber / PyMuPDF, CPU) | Deterministik, cepat |
| OCR halaman scan | **Lokal** (PaddleOCR, GPU) | Data rekening sensitif dan volumenya besar |
| Structuring halaman yang gagal parser | **Lokal dulu** (Qwen 7B) → **cloud** (Claude Haiku / GPT-4.1-mini) bila masih gagal validasi | Hemat biaya, data tetap lokal untuk mayoritas halaman |
| Klasifikasi jenis dokumen (faktur/bupot/SPT) | **Lokal** (Qwen 7B atau aturan kata kunci) | Murah, cukup akurat |
| Embedding untuk pencarian dokumen/regulasi (fase lanjut) | **Lokal** (bge-m3) | Tidak perlu kirim isi dokumen ke luar |

Kebijakan privasi structuring diatur oleh satu variabel:

```
OCR_LLM_POLICY = local_only | local_first (default) | cloud_first
```

- `local_only`: halaman yang tetap gagal ditandai "Perlu dicek" untuk dikoreksi manual di UI, tidak pernah dikirim ke cloud.
- `local_first`: eskalasi ke cloud hanya untuk halaman yang gagal validasi saldo setelah dicoba lokal.
- `cloud_first`: perilaku kode sekarang. Dipakai sebagai pembanding saat benchmark.

---

## 3. Pipeline OCR rekening koran (5 layer)

```
Upload PDF ──► POST /ocr/scan  → simpan file, buat job (status=queued) → balas job_id SEGERA
                                   │
                         Worker antrean (1 job GPU sekaligus)
                                   │
   ┌───────────────────────────────▼───────────────────────────────┐
   │ L1  Deteksi tipe PER HALAMAN (bukan per dokumen)              │
   │     karakter teks ≥ 50 → native, selain itu → scan            │
   │     (rekening koran sering campuran: hal. 1 native, lampiran scan) │
   └───────────────┬───────────────────────────────┬───────────────┘
           native  │                               │ scan
   ┌───────────────▼──────────────┐   ┌────────────▼───────────────────┐
   │ L2A Ekstraksi deterministik  │   │ L2B OCR GPU                    │
   │  pdfplumber tables +         │   │  render 300 dpi (PyMuPDF)      │
   │  PyMuPDF words+koordinat     │   │  → deskew → PaddleOCR          │
   │  → parser heuristik/per bank │   │  → teks + bbox per baris       │
   └───────────────┬──────────────┘   │  → rekonstruksi kolom (x-pos)  │
                   │                  │  → parser heuristik            │
                   │                  └────────────┬───────────────────┘
                   └──────────────┬────────────────┘
   ┌──────────────────────────────▼────────────────────────────────┐
   │ L3  VALIDASI per halaman (kunci desain ini)                   │
   │     a. cek saldo berjalan: saldo[i-1] + kredit − debit = saldo[i] │
   │        (toleransi Rp 1, sambung antarhalaman)                 │
   │     b. fill rate ≥ 70% & jumlah baris wajar                   │
   │     LULUS → simpan.  GAGAL → eskalasi halaman itu saja.       │
   └──────────────────────────────┬────────────────────────────────┘
                                  │ halaman gagal
   ┌──────────────────────────────▼────────────────────────────────┐
   │ L4  Eskalasi bertingkat (per halaman)                         │
   │   T1  LLM lokal  Qwen2.5 7B (Ollama, output TSV)  → validasi lagi │
   │   T2  LLM cloud  Claude Haiku 4.5 → GPT-4.1-mini  → validasi lagi │
   │       (hanya bila OCR_LLM_POLICY ≠ local_only)                │
   │   T3  tandai "Perlu dicek" → koreksi manual di UI Scanner     │
   └──────────────────────────────┬────────────────────────────────┘
   ┌──────────────────────────────▼────────────────────────────────┐
   │ L5  Simpan ocr_results (+ sumber: parser/lokal/cloud/manual,  │
   │     flag saldo), update processed_pages, export Excel         │
   └───────────────────────────────────────────────────────────────┘
```

### Kenapa validasi saldo, bukan fill rate saja

Fill rate cuma memeriksa apakah kolom terisi, bukan apakah isinya benar. Angka yang salah baca ("8" terbaca "3") tetap lolos. Cek saldo berjalan menangkap kesalahan itu tepat di baris yang salah, dan sudah tersedia di setiap rekening koran tanpa biaya tambahan. Baris yang gagal juga langsung dipakai sebagai badge **"Saldo tidak cocok"** di redesign UI Scanner.

### Kenapa output LLM lokal pakai TSV, bukan JSON

LLM lokal di RTX 3050 kira-kira hanya menghasilkan **25–40 token/detik**. Satu halaman berisi ~30 transaksi dalam JSON butuh ±1.200 token output, yaitu **30–50 detik per halaman**. TSV (`tanggal\tketerangan\tdebit\tkredit\tsaldo`) memangkas output sekitar 2–3×, dan parsing-nya lebih tahan terhadap output yang terpotong. Format JSON tetap dipakai untuk model cloud karena kode sekarang sudah stabil dengan JSON.

Implikasinya: **LLM lokal tidak boleh dipakai untuk semua halaman.** Ia hanya menjadi tier eskalasi. Target realistisnya ≤ 20% halaman yang sampai ke T1.

### Perkiraan waktu dokumen 50 halaman (wajib benchmark)

| Skenario | Perkiraan |
|---|---|
| Native, 90% lolos parser, 5 halaman ke Qwen lokal | ~5 dtk + ~3–4 menit |
| Scan penuh: OCR 50 halaman + 10 halaman ke Qwen lokal | ~2–4 menit OCR + ~6–8 menit LLM |
| Kode sekarang (cloud-first, semua halaman ke Haiku) | ~1–2 menit, tapi seluruh data keluar ke cloud |

Karena prosesnya bisa sampai hitungan menit, **job latar + progres per halaman wajib ada**. Kalau tidak, UX-nya lebih buruk dari kondisi sekarang.

---

## 4. Chat AI di server lokal

Alurnya tetap cloud, dengan tiga perbaikan:

1. **Fallback otomatis antarpenyedia**: Claude gagal/timeout/429 → coba ulang sekali ke OpenAI, dengan penanda di UI ("dijawab oleh OpenAI"). Saat ini model hanya dipilih manual.
2. **Konteks dokumen dipangkas secara lokal**: teks lampiran panjang diringkas atau dipilih potongannya dengan embedding bge-m3 lokal sebelum dikirim. Hasilnya lebih hemat token dan lebih sedikit data yang keluar.
3. **Mode "Lokal" opsional** (Qwen 7B) di pemilih model untuk pertanyaan umum atau saat internet mati, dengan label jelas: *"Mode lokal: akurasi regulasi lebih rendah."*

Model yang dipakai kode saat ini tidak diubah: chat `claude-sonnet-4-6` / `gpt-4.1`, structuring dan judul `claude-haiku-4-5-20251001` / `gpt-4.1-mini`. Semua nama model dipindah ke `.env` supaya bisa di-upgrade tanpa mengubah kode.

---

## 5. Perubahan kode

### 5.1 Konfigurasi baru (`backend/app/config.py` + `.env`)

```env
# Cloud (sudah ada)
OPENAI_API_KEY=...
ANTHROPIC_API_KEY=...
CHAT_MODEL_CLAUDE=claude-sonnet-4-6
CHAT_MODEL_OPENAI=gpt-4.1
OCR_CLOUD_MODEL_CLAUDE=claude-haiku-4-5-20251001
OCR_CLOUD_MODEL_OPENAI=gpt-4.1-mini

# Lokal (baru)
LOCAL_LLM_URL=http://127.0.0.1:11434
LOCAL_LLM_MODEL=qwen2.5:7b-instruct-q4_K_M
LOCAL_LLM_TIMEOUT_S=120
OCR_ENGINE=paddle            # paddle | tesseract
OCR_LLM_POLICY=local_first   # local_only | local_first | cloud_first
OCR_DPI=300
REDIS_URL=redis://127.0.0.1:6379/0
```

### 5.2 File

| File | Perubahan |
|---|---|
| `services/ocr_service.py` **(✅ fase 2)** | `process_pdf()` deterministik-dulu. `parse_pages()` membaca tiap halaman dengan 3 parser (posisi kata/header yang terbawa antarhalaman, tabel pdfplumber, baris teks) dan memilih yang saldo berjalannya paling cocok. `evaluate_pages()` memvalidasi per halaman (fill rate, cakupan baris, saldo, alasan gagal). ✅ fase 4: halaman tanpa teks (< 50 karakter) di-OCR lalu masuk parser layout + baris teks yang sama; baris bersumber `ocr`. PDF ditolak hanya bila tidak ada halaman yang terbaca |
| `services/scan_ocr.py` **(✅ fase 4)** | Render halaman (PyMuPDF, 300 dpi) → RapidOCR (model PP-OCR PaddleOCR di ONNX Runtime) atau Tesseract `ind+eng`. Kotak baris dipecah jadi kata berposisi (proporsional per karakter), di-deskew dari kemiringan median, dikonversi ke point PDF, sehingga parser layout dipakai apa adanya |
| `services/llm_ocr_service.py` | ✅ fase 2: `structure_pages()` menerima **daftar halaman gagal** (halaman berurutan digabung maks. 3, tiap baris membawa nomor halaman, `None` bila kedua penyedia gagal). Hasil AI hanya dipakai bila skor saldonya ≥ parser. Fase 3: tambah `structure_local()` (Ollama, TSV) sebelum cloud |
| `services/local_llm.py` **(✅ fase 3)** | Klien Ollama (httpx, `/api/chat`, temperature 0, `keep_alive` 30 menit). Judul percakapan dicoba lokal dulu (timeout 20 dtk), lalu cloud. Tier T1 OCR: `structure_local_page()` per halaman, output TSV; bila server lokal tak terjangkau, sisa halaman langsung ke T2 tanpa mencoba lagi |
| `services/ai_service.py` | Fallback otomatis Claude ↔ OpenAI, nama model dari config |
| `tasks/ocr_worker.py` **(✅ fase 1)** | Antrean berbasis Postgres di dalam proses uvicorn (`FOR UPDATE SKIP LOCKED`, heartbeat, requeue job macet, maks 2 percobaan). Fase 3: pindah ke worker `arq` (Redis) terpisah yang memegang kunci GPU |
| `routers/ocr.py` | `/scan` hanya simpan file + enqueue → `202 {job_id}`. `GET /jobs/{id}` untuk polling. `PATCH /results/{id}` untuk koreksi manual (`is_corrected=true`) |
| `models/ocr_result.py` + migrasi | Kolom `source` (`parser`/`local_llm`/`cloud_llm`/`manual`), `balance_ok` (bool), `page_no` |
| `requirements.txt` | `paddleocr`, `paddlepaddle-gpu` (sesuaikan versi CUDA), `pytesseract`, `arq`, `redis`. `pymupdf` sudah ada |

### 5.3 Frontend (sesuai redesign canvas)

- Scanner: polling `GET /ocr/jobs/{id}` tiap 2 dtk, bar progres "Hal n/N", filter "Perlu dicek", edit baris inline, badge sumber hasil (Parser / AI lokal / AI cloud / Manual).
- Pengaturan admin: pilihan `OCR_LLM_POLICY` per kantor (fase lanjut).

---

## 6. Deploy server lokal

1. **OS**: Ubuntu Server 24.04 LTS, driver NVIDIA terbaru yang stabil, cek dengan `nvidia-smi`.
2. **Docker + nvidia-container-toolkit**. Layanan: `postgres`, `redis`, `backend`, `ocr-worker` (pakai GPU), `frontend`, `ollama` (pakai GPU), `nginx`.
3. **Ollama**: `ollama pull qwen2.5:7b-instruct-q4_K_M` (bisa juga `qwen3:8b` Q4 untuk dibandingkan, pilih yang menang di benchmark).
4. **GPU hanya untuk `ocr-worker` dan `ollama`.** Worker memegang kunci GPU, jadi OCR dan LLM lokal berjalan bergantian, tidak paralel.
5. **Akses dari luar kantor**: Cloudflare Tunnel atau Tailscale. Jangan port-forward 80/443 langsung dari router.
6. **Backup**: `pg_dump` harian + folder upload ke disk kedua atau cloud storage terenkripsi. SSD 1 TB adalah titik kegagalan tunggal.
7. **Listrik**: pasang UPS. Server lokal yang mati mendadak berisiko merusak database dan job yang sedang berjalan.
8. **Keamanan**: Ollama hanya listen di `127.0.0.1` atau jaringan Docker internal, tidak pernah dibuka ke LAN.

---

## 7. Fase implementasi

| Fase | Isi | Hasil |
|---|---|---|
| **1. Fondasi** ✅ 2026-12-01 | Job antrean + polling, validasi saldo berjalan, kolom `source`/`balance_ok`, model di `.env` | Scan tidak lagi memblokir request; kualitas terukur per baris |
| **2. Balik urutan** ✅ 2026-12-02 | Parser deterministik dulu, eskalasi cloud hanya untuk halaman gagal (`local_first` tanpa tier lokal dulu) | Biaya & data ke cloud turun drastis tanpa butuh GPU |
| **3. Server lokal + LLM lokal** ✅ 2026-12-02 | Deploy ke PC, Ollama + Qwen, tier T1 TSV, judul chat lokal | Mayoritas eskalasi selesai tanpa cloud |
| **4. OCR scan** ✅ 2026-12-02 | PP-OCR (RapidOCR/ONNX, CPU) + Tesseract cadangan, deteksi per halaman | PDF hasil scan/foto didukung |
| **5. Koreksi manual & RAG** ✅ 2026-12-02 | Edit baris di UI (sumber `manual`, saldo dicek ulang), embedding bge-m3 untuk lampiran chat, OCR lampiran scan/foto, fallback Claude ↔ OpenAI | Lingkaran koreksi tertutup; chat lebih hemat token |

Fase 1–2 bisa dikerjakan **sebelum** pindah server, karena tidak butuh GPU.

---

## 8. Benchmark yang harus dijalankan sebelum mengunci ambang

Siapkan 20 rekening koran (campuran bank, native/scan, 1–60 halaman) dengan kunci jawaban manual, lalu ukur untuk tiap kebijakan (`cloud_first`, `local_first`, `local_only`):

- % baris dengan **saldo cocok**, dan % halaman yang sampai ke T1, T2, dan T3
- waktu total per dokumen, puncak VRAM (`nvidia-smi dmon`), puncak RAM
- biaya API per dokumen
- Qwen2.5 7B vs Qwen3 8B pada halaman yang sama (akurasi dan token/detik)

Ambang `QUALITY_FILL_RATE`, toleransi saldo, `LOCAL_LLM_TIMEOUT_S`, dan ukuran chunk ditetapkan dari hasil ini, bukan dari perkiraan.

---

## 9. Risiko

| Risiko | Mitigasi |
|---|---|
| VRAM habis (OCR + LLM berbarengan) → crash CUDA OOM | Kunci GPU tunggal di worker, `OLLAMA_MAX_LOADED_MODELS=1` |
| LLM lokal lambat, antrean menumpuk saat banyak user | Batasi T1 per dokumen (misal maks 15 halaman), sisanya ke T2 atau T3 sesuai kebijakan |
| Qwen 7B "memperbaiki" angka secara mengarang | Hasil T1 **wajib** lolos validasi saldo; kalau gagal tidak disimpan sebagai benar |
| Internet putus | OCR & parser tetap jalan; chat otomatis menawarkan mode lokal |
| Server rusak / SSD gagal | Backup harian ke luar mesin + UPS |

---

## Catatan hasil fase 2–3 (2026-12-02, server kkpanwar)

- Qwen2.5 7B Q4 di RTX 3050: **context 6144 → 100% GPU, ~34 token/detik**. Context 8192 meluber ke CPU (<1 token/detik), jadi `LOCAL_LLM_NUM_CTX=6144`.
- Output TSV diganti format `|` + satu contoh: Qwen 7B menulis `<TAB>` secara harfiah. Satu halaman ~7–20 detik.
- 5 rekening koran asli (4 BCA 2–39 halaman, 1 BRI): setelah perbaikan parser layout, **semua halaman BCA lolos tanpa LLM** dan jumlah serta total baris sama persis dengan ringkasan MUTASI CR/DB dari BCA. Halaman BRI yang gagal saldo diperbaiki Qwen dalam 7 detik.
- Deploy: systemd (bukan Docker) mengikuti `deploy.sh`, Cloudflare Tunnel `docscan-kkpanwar` → nginx 127.0.0.1:80 → docscan.msarconsulting.com.


## Catatan hasil fase 4 (2026-12-02)

- **Mesin OCR**: model PaddleOCR (PP-OCR) dijalankan lewat **RapidOCR + ONNX Runtime di CPU**, bukan `paddlepaddle-gpu`. Alasannya: paket Paddle ~2 GB dan terikat versi CUDA, sedangkan GPU 6 GB sudah dipakai Qwen (4,5 GB). Di CPU 8 core: **~4–5 detik per halaman** pada 300 dpi, tanpa berebut VRAM. `OCR_USE_GPU=true` tersedia bila nanti dipasang `onnxruntime-gpu`.
- **Benchmark**: 3 rekening koran asli (BCA 4 hal., BNI 5 hal., BRI 2 hal.) diubah jadi PDF gambar 150 dpi (kualitas scan kantor yang pas-pasan), lalu dibandingkan dengan hasil parse PDF aslinya: **66/66 baris identik** (debit, kredit, saldo), hasil validasi per halaman sama persis.
- **Parser BNI format 2026** ikut diperbaiki (berlaku juga untuk PDF asli): tanggal dan nominal tercetak di baris visual berbeda, nominal bertanda `+`/`-`, dan satu file berisi beberapa laporan bulanan dengan SALDO AWAL masing-masing. Baris SALDO AWAL kini disimpan sebagai jangkar saldo, dan validator memulai rantai baru di setiap SALDO AWAL. BNI yang sebelumnya 3 dari 5 halaman gagal (dikirim ke LLM) kini lolos semua tanpa LLM.
- Belum ditangani: halaman yang diputar 90°/180° (perlu deteksi orientasi) dan foto miring berat (>10°).

## Catatan fase 5 (2026-12-02)

- **RAG lampiran** (`services/attachment_service.py`): total lampiran ≤ 24.000 karakter tetap dikirim utuh (median lampiran saat ini 919 karakter, jadi kebanyakan chat tidak berubah). Yang lebih panjang dipotong per ~1.200 karakter, di-embed **bge-m3 di CPU** (Ollama `num_gpu: 0`, supaya Qwen tidak terlempar dari GPU), disimpan di tabel `document_chunks` (JSONB, tanpa pgvector), lalu hanya potongan paling mirip dengan pertanyaan terakhir (+ pertanyaan sebelumnya) yang dikirim, maks. 16.000 karakter. Embedding dibuat di latar saat dokumen dilampirkan. Bila Ollama mati, lampiran dipotong dari awal tiap dokumen: chat tidak pernah gagal karena RAG.
- **OCR lampiran chat**: PDF tanpa teks dan foto JPG/PNG yang diunggah di-OCR di latar (maks. 30 halaman), sehingga AI bisa membacanya.
- **Fallback penyedia**: bila Claude/OpenAI gagal sebelum mengirim kata pertama, jawaban otomatis diambil dari penyedia lain dengan catatan di awal jawaban. Gagal di tengah jawaban tidak diulang (teks akan dobel).
- **Koreksi manual** sudah lengkap sejak redesign: edit baris menandai `source=manual`, `is_corrected`, dan memvalidasi ulang saldo seluruh job.
- Belum dikerjakan: mode chat "Lokal" (Qwen) di pemilih model — kualitas jawaban regulasi Qwen 7B terlalu rendah untuk dijadikan pilihan biasa.
