# Product Requirements Document (PRD): CoterieLearn

**Versi:** 1.1 (Updated with Polyglot & Security Architecture Refinements)\
**Tagline:** Collaborative AI-Powered Study Room Platform\
**Target Audiens Dokumen:** Developer (panduan belajar & implementasi) dan AI Coding Agents (sumber kebenaran arsitektur, kontrak API/antrean, dan batasan teknis).

---

## 1. Ringkasan Produk & Tujuan

**CoterieLearn** adalah platform ruang belajar kolaboratif berbasis web untuk mahasiswa yang dirancang untuk mengolah materi perkuliahan skala besar (6–13 file PDF dengan panjang 50–100 halaman per file) menjadi ruang diskusi real-time, asisten tanya jawab bersitasi halaman yang akurat, flashcard, serta paket kuis pilihan ganda tervalidasi hingga 50 soal.

Sistem ini dibangun menggunakan **Polyglot Microservices Architecture** untuk memisahkan beban kerja I/O real-time dari beban komputasi ekstraksi dokumen dan orkestrasi AI, sehingga tetap ringan saat dideploy dengan sumber daya terbatas namun tangguh memproses ribuan halaman dokumen.

---

## 2. Arsitektur Sistem & Pembagian Tanggung Jawab

```text
[coterielearn-web (Next.js)]
        │  REST API + WebSocket
        ▼
[coterielearn-core (Express.js + TypeScript)] ◄── Internal Webhook (HMAC-SHA256) ──┐
   │         │                    │                                                │
   │ S3 Put  │ AES-256-GCM        │ Redis Streams (XADD)                           │
   ▼         ▼                    ▼                                                │
[S3 Storage] [PostgreSQL + pgvector]  [Redis (Streams, Cache, Memory)]             │
   ▲         ▲                    │                                                │
   │ S3 Get  │ Decrypt BYOK       │ Consumer Group (XREADGROUP + XACK)             │
   │         │ & Vector Insert    ▼                                                │
   └─────────┴────────── [coterielearn-ai-worker (Python + PyMuPDF + LangGraph)] ──┘
                                  │
                                  ▼
                         [LLM APIs: Gemini / Groq]
```

| Komponen | Teknologi | Tanggung Jawab Utama |
| :--- | :--- | :--- |
| **`coterielearn-web`** | Next.js (TypeScript) | UI manajemen Coterie Room, chat real-time, PDF viewer dengan lompatan halaman sitasi, pengerjaan kuis interaktif, flashcard, pengaturan BYOK, dan widget Coterie Guide. |
| **`coterielearn-core`** | Express.js (TypeScript) | API Gateway, autentikasi, otorisasi (RBAC & anti-IDOR), manajemen anggota room, koneksi WebSocket, enkripsi BYOK, upload PDF ke Object Storage, produser Redis Streams, dan penerima Internal Webhook. |
| **`coterielearn-ai-worker`** | Python (PyMuPDF, LangGraph, Native SDK) | Konsumen Redis Streams terisolasi untuk streaming ekstraksi PDF hemat RAM, Native RAG, validasi kuis berbasis LangGraph, dekripsi BYOK di memori, dan pengirim Internal Webhook. |
| **Database** | PostgreSQL + `pgvector` | Penyimpanan data relasional (user, room, dokumen, kuis, encrypted BYOK keys) sekaligus vektor embedding (`pgvector`) dan Full-Text Search (`tsvector`). |
| **Cache & Queue** | Redis 7 | Message queue lintas bahasa via **Redis Streams**, cache jawaban RAG, serta Sliding Window Memory & Running Summary percakapan. |
| **Object Storage** | S3-Compatible (Lokal: RustFS/MinIO; Produksi: Cloudflare R2 / Backblaze B2) | Penyimpanan file PDF terpusat antar container agar `coterielearn-core` dan `coterielearn-ai-worker` tidak bergantung pada shared local filesystem. |

---

## 3. Agent Implementation Guardrails (Aturan Wajib)

Bagian ini merupakan **non-negotiable constraints** yang wajib dipatuhi oleh developer maupun AI Coding Agents selama penulisan kode:

1. **Wajib Redis Streams untuk Antrean Lintas Bahasa:** Jangan gunakan BullMQ (Node-only) atau Celery/RQ (Python-only). Komunikasi antrean Express ↔ Python wajib menggunakan **Redis Streams** (`XADD`, `XREADGROUP`, `XACK`) dengan kontrak payload JSON yang terdefinisi di Bagian 6.1.
2. **Dilarang Berbagi Folder Lokal untuk PDF:** Express tidak boleh meneruskan local file path ke Python. Express wajib mengunggah PDF ke S3-Compatible Object Storage menggunakan AWS SDK v3, lalu mengirim `object_key` melalui Redis Stream. Python mengunduh langsung dari Object Storage.
3. **Dilarang Menaruh Plaintext API Key di Redis:** Express wajib mengenkripsi API Key BYOK dengan **AES-256-GCM** dan menyimpannya di PostgreSQL. Payload Redis Stream hanya berisi referensi (`room_id` / `key_owner_user_id`). Python Worker mengambil ciphertext dari PostgreSQL dan mendekripsinya langsung di RAM sesaat sebelum panggilan API LLM menggunakan shared `ENCRYPTION_MASTER_KEY`.
4. **Wajib Normalisasi Query & Cache Versioning pada RAG:** Sebelum hashing SHA-256, teks pertanyaan wajib dinormalisasi (lowercase, trim, hapus tanda baca, rapikan spasi ganda). Kunci cache wajib menyertakan `doc_version` milik room agar cache lama otomatis gugur saat Leader menambah atau menghapus PDF.
5. **Wajib Deteksi PDF Hasil Scan (Empty Text Guard):** Saat ekstraksi PyMuPDF selesai, worker wajib memeriksa apakah teks yang diekstrak kosong atau di bawah ambang batas minimum. Jika terdeteksi PDF hasil scan gambar, hentikan proses embedding dan kirim status gagal yang informatif ke pengguna melalui webhook.
6. **Dilarang Hardcode Nama Model Embedding:** Model embedding (dan dimensinya) wajib dibaca dari environment variable (`EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS`) agar mudah diperbarui saat versi model di Google AI berubah.
7. **Batasan Memori Ekstraksi PDF:** Worker wajib memproses antrean PDF dengan `concurrency = 1`, iterasi halaman per halaman (`page-by-page`), melakukan batch embedding per 20 chunk, dan membebaskan objek halaman dari RAM (`del page`) agar konsumsi memori tetap di bawah 150 MB.

---

## 4. Aktor, RBAC & Kuota Penggunaan

### 4.1 Matriks Hak Akses (RBAC)

Validasi peran wajib diterapkan di tiga lapis sekaligus: REST API middleware, WebSocket event handler, dan AI Tool Calling.

| Fitur / Aksi | Room Leader | Room Member |
| :--- | :---: | :---: |
| Membuat / Menghapus Coterie Room | Ya | Tidak |
| Mengundang / Mengeluarkan Anggota Room | Ya | Tidak |
| Mengunggah / Menghapus File PDF Dosen | Ya | Tidak |
| Memicu Pembuatan Kuis (s.d. 50 Soal) & Flashcard | Ya (Eksklusif) | Tidak (`403 Forbidden`) |
| Memulai Sesi Mengerjakan Kuis Bersama | Ya | Tidak |
| Mengatur Webhook Eksternal (Discord / Telegram) | Ya | Tidak |
| Bertanya ke `@Coterie` & Mengakses Sitasi PDF | Ya | Ya |
| Berdiskusi di Grup Chat Real-time (WebSocket) | Ya | Ya |
| Mengatur API Key Pribadi (BYOK) di Profil | Ya | Ya |

### 4.2 Tiering Kuota (Free-Tier Protection)

* **Mode Reguler (Tanpa BYOK — Pakai Key Server):** Maksimal **3 PDF** per Coterie Room dan maksimal **15 soal** per kali generate kuis.
* **Mode Ujian / UAS (Dengan BYOK):** Jika Leader menyimpan API Key Google AI Studio (Gemini) dan Groq miliknya di pengaturan profil, batas kapasitas terbuka hingga **15 PDF** (\~1.500 halaman) dan **50 soal pilihan ganda** dalam satu kali generate.

---

## 5. Spesifikasi Fungsional & Alur Kerja End-to-End

### FR-1: Unggah Multi-PDF & Memory-Safe Streaming Indexing

1. Leader mengunggah 1 hingga 15 file PDF melalui `coterielearn-web` ke `coterielearn-core`.
2. Express memvalidasi peran (`role === 'LEADER'`), kuota room (Reguler vs BYOK), MIME type (`application/pdf`), dan magic bytes file.
3. Express mengunggah tiap file ke S3-Compatible Object Storage dengan key `rooms/{room_id}/pdfs/{document_id}.pdf`, mencatat metadata dokumen dengan status `PROCESSING` di PostgreSQL, lalu memasukkan 1 job per file ke Redis Stream `coterie:stream:pdf_ingestion` dan langsung mengembalikan `HTTP 202 Accepted`.
4. `coterielearn-ai-worker` mengonsumsi stream secara sekuensial (`concurrency = 1`) dan mengunduh file dari S3 ke buffer/file sementara terisolasi.
5. **Page-by-Page Streaming (PyMuPDF):** Worker mengiterasi halaman satu per satu (`for page_num, page in enumerate(doc):`), mengekstrak teks, dan menghitung total karakter valid.
6. **Scanned PDF Guard:** Jika total karakter hasil ekstraksi di seluruh dokumen `< 50` karakter (atau >80% halaman tidak memiliki lapisan teks), worker membatalkan indexing, mengubah status dokumen menjadi `FAILED_SCANNED`, menembak Internal Webhook `PDF_FAILED` dengan pesan ramah pengguna, lalu melakukan `XACK` pada pesan Redis Stream.
7. **Chunking & Batch Embedding:** Jika valid, teks dibersihkan dan dipotong berbasis struktur paragraf/sub-bab (\~500–800 karakter, overlap 100 karakter) dengan metadata `{room_id, document_id, file_name, page_number}`. Setiap 20 chunk terkumpul, worker memanggil API Embedding sesuai `EMBEDDING_MODEL`, menyimpan vektor dan `tsvector` ke PostgreSQL, lalu menghapus referensi halaman (`del page`) agar RAM tetap `< 150 MB`.
8. Setelah 1 PDF selesai diindeks:
   * Status dokumen diperbarui menjadi `READY`.
   * Nilai `doc_version` milik `room_id` dinaikkan (`+1`) untuk menggugurkan cache RAG lama.
   * File sementara lokal di container Python dihapus.
   * Worker mengirim Internal Webhook `PDF_READY` ke Express agar UI berubah menjadi *"Siap Digunakan"* secara real-time, lalu menjalankan `XACK`.

*(Catatan Penghapusan PDF: Ketika Leader menghapus PDF, Express menghapus objek di S3, menghapus record & chunk terkait di PostgreSQL, dan langsung menaikkan `doc_version` milik room tersebut.)*

### FR-2: Tanya Jawab Materi & Sitasi (`@Coterie` Native RAG)

1. Pengguna mengirim pertanyaan di tab Q&A atau menyebut `@Coterie [pertanyaan]` di grup chat.
2. **Normalisasi Query:** Sistem menormalisasi teks pertanyaan (`lowercase` -> `trim` -> hapus tanda baca -> kompres spasi berlebih), lalu menghitung `sha256_query`.
3. **Versioned Cache Check:** Sistem mengambil `doc_version` terbaru untuk `room_id` dan mengecek Redis key `coterie:cache:rag:{room_id}:v{doc_version}:{sha256_query}`. Jika *cache hit*, jawaban langsung dikembalikan dalam `< 50 ms`.
4. **Hybrid Search (PostgreSQL):** Jika *cache miss*, sistem menjalankan pencarian gabungan antara **Cosine Similarity (`pgvector`)** dan **Full-Text Search (`tsvector`)** dengan Reciprocal Rank Fusion (RRF) atau skor berbobot.
5. **Context Pruning & Generation:** Diambil maksimal **5 chunk** paling relevan, dibungkus dalam tag XML `<source_material>...</source_material>` (mitigasi prompt injection), lalu dikirim ke LLM menggunakan Native SDK (`google-genai` atau `groq`) dengan aturan wajib menyertakan sitasi halaman eksplisit (`[Nama File, Hal. X]`).
6. Hasil jawaban disimpan ke Redis Cache (dengan TTL, misal 24 jam) dan dikirim kembali ke pengguna.

### FR-3: Pembuatan Kuis 50 Soal (Map-Reduce + LangGraph Validation)

1. Leader memilih daftar PDF ujian dan jumlah soal (maks 15 untuk Reguler, maks 50 untuk BYOK). Express memvalidasi RBAC + kuota, membuat record `quiz_job` berstatus `QUEUED`, mendorong payload ke `coterie:stream:quiz_gen`, dan membalas `HTTP 202 Accepted`.
2. **Map Phase (Distribusi Merata):** Worker mengambil chunk perwakilan secara proporsional dari seluruh PDF terpilih (\~4–5 chunk inti per PDF) agar materi awal hingga akhir semester terwakili secara adil.
3. **Batching 5 × 10 Soal:** Target 50 soal dipecah menjadi 5 batch berurutan (masing-masing menghasilkan 10 soal dari kombinasi 2–3 PDF).
4. **Orkestrasi LangGraph per Batch:**
   * **Node Generator (Groq Llama 3.3 70B):** Menghasilkan 10 soal pilihan ganda (pertanyaan, opsi A–D, kunci jawaban, pembahasan singkat, sitasi file & halaman) dalam format JSON terstruktur.
   * **Node Fact-Checker (Gemini Flash):** Memverifikasi bahwa setiap kunci jawaban didukung secara faktual oleh teks PDF sumber dan tidak ambigu/memiliki jawaban ganda.
   * **Conditional Edge:** Jika ada soal gagal validasi/halusinasi, graph mengulang perbaikan maksimal **1 kali loop** per batch.
5. **Rate Limit Pacing & Live Progress:** Setiap 1 batch (10 soal) rampung, worker mengirim Internal Webhook `QUIZ_PROGRESS` (WebSocket menampilkan *"Menyusun kuis: 20/50 soal tervalidasi..."*), lalu melakukan jeda aman `sleep(4)` detik sebelum batch berikutnya.
6. Setelah seluruh batch selesai, paket soal disimpan ke PostgreSQL (dan di-cache di Redis bila perlu), worker mengirim Internal Webhook `QUIZ_COMPLETED`, lalu `XACK` pada Redis Stream.

### FR-4: Manajemen Konteks Grup, Tool Calling & Coterie Guide

* **Sliding Window Memory:** Riwayat chat disimpan pada Redis List `coterie:room:{id}:history`, namun prompt LLM hanya mengambil **6 pesan terakhir** untuk efisiensi token.
* **Running Summary:** Setiap kelipatan **10 pesan**, sistem merangkum diskusi lama menjadi satu paragraf ringkas pada `coterie:room:{id}:summary` dan menyisipkannya ke dalam System Prompt.
* **Coterie Guide (Website Assistant):** Widget bantuan di sudut layar menggunakan System Prompt statis berisi panduan penggunaan CoterieLearn tanpa menyentuh `pgvector` maupun memori grup.
* **Tool Calling `@Coterie`:**
  * `find_topic_in_pdfs(query: str)`: Melacak daftar file PDF dan nomor halaman yang membahas topik tertentu.
  * `request_quiz_creation(pdf_ids: list, question_count: int)`: Memicu pembuatan kuis langsung dari chat. Backend wajib memverifikasi `role === 'LEADER'`; jika Member yang meminta, bot menolak dengan sopan.
  * `open_app_settings(section: str)`: Digunakan oleh Coterie Guide untuk mengarahkan navigasi UI ke pengaturan BYOK atau pembuatan room.

### FR-5: Alur Keamanan API Key BYOK (Zero-Plaintext-in-Queue)

1. Pengguna memasukkan API Key Gemini dan/atau Groq di halaman pengaturan profil `coterielearn-web`.
2. `coterielearn-core` mengenkripsi key menggunakan **AES-256-GCM** dengan `ENCRYPTION_MASTER_KEY` (32-byte key dari env) dan random 12-byte IV, lalu menyimpan `{encrypted_key, iv, auth_tag}` ke tabel `user_api_keys` di PostgreSQL.
3. Saat tugas AI (indexing/RAG/kuis) dijalankan, Express **tidak pernah** menyertakan API key dalam payload Redis Stream; Express hanya mengirim `key_owner_user_id` (ID Leader) dan flag `use_byok: true`.
4. `coterielearn-ai-worker` membaca ciphertext, IV, dan auth tag langsung dari PostgreSQL, mendekripsinya di memori menggunakan `ENCRYPTION_MASTER_KEY` sesaat sebelum inisialisasi SDK LLM, dan membuang referensi variabel setelah panggilan selesai.

### FR-6: Internal & External Webhook

* **Internal Webhook (`POST /api/webhooks/coterie-worker`):** Python menandatangani body JSON mentah menggunakan `WEBHOOK_SECRET` dengan **HMAC-SHA256** dan mengirimkannya di header `X-Coterie-Signature`. Express wajib memverifikasi tanda tangan dengan perbandingan *constant-time* (`crypto.timingSafeEqual`) sebelum meneruskan update ke WebSocket room.
* **External Webhook (Opsional):** Leader dapat mendaftarkan URL Webhook Discord atau Telegram kelas untuk mengirim notifikasi otomatis setiap kali PDF selesai diindeks atau paket kuis baru telah siap.

---

## 6. Kontrak Teknis (Untuk Implementasi & AI Agents)

### 6.1 Kontrak Redis Streams (Express ↔ Python)

* **Mekanisme:** Express menggunakan `XADD`; Python Worker menggunakan Consumer Group (`XGROUP CREATE ... MKSTREAM` + `XREADGROUP`) dan wajib memanggil `XACK` hanya setelah proses tuntas atau gagal secara permanen (terminal error). Pesan yang menggantung akibat crash worker dapat di-reclaim menggunakan `XAUTOCLAIM`.

**Stream 1: `coterie:stream:pdf_ingestion`**\
Consumer Group: `cg-pdf-workers`

```json
{
  "job_id": "uuid-v4",
  "room_id": "uuid-v4",
  "document_id": "uuid-v4",
  "file_name": "Pertemuan_04_Normalisasi.pdf",
  "object_key": "rooms/{room_id}/pdfs/{document_id}.pdf",
  "key_owner_user_id": "uuid-v4-or-null",
  "use_byok": true,
  "created_at": "2026-12-19T10:00:00Z"
}
```

**Stream 2: `coterie:stream:quiz_gen`**\
Consumer Group: `cg-quiz-workers`

```json
{
  "job_id": "uuid-v4",
  "quiz_id": "uuid-v4",
  "room_id": "uuid-v4",
  "document_ids": ["uuid-doc-1", "uuid-doc-2"],
  "question_count": 50,
  "batch_size": 10,
  "key_owner_user_id": "uuid-v4-or-null",
  "use_byok": true,
  "created_at": "2026-12-19T10:05:00Z"
}
```

### 6.2 Konvensi Keyspace Redis

| Pattern Kunci | Tipe | Kegunaan & Aturan |
| :--- | :--- | :--- |
| `coterie:stream:pdf_ingestion` | Stream | Antrean indexing PDF (1 message = 1 PDF). |
| `coterie:stream:quiz_gen` | Stream | Antrean generate kuis & flashcard. |
| `coterie:room:{room_id}:doc_version` | String (Int) | Counter versi dokumen room (di-`INCR` tiap upload selesai / hapus PDF). |
| `coterie:cache:rag:{room_id}:v{ver}:{sha256}` | String (JSON) | Cache hasil RAG; query wajib dinormalisasi sebelum hash; TTL 24 jam. |
| `coterie:room:{room_id}:history` | List | Sliding window chat room (di-`LTRIM` / dibaca 6 pesan terakhir). |
| `coterie:room:{room_id}:summary` | String | Ringkasan berjalan yang diperbarui tiap 10 pesan. |

### 6.3 Kontrak Internal Webhook

* **Endpoint:** `POST /api/webhooks/coterie-worker`
* **Header Wajib:**
  * `Content-Type: application/json`
  * `X-Coterie-Signature: sha256=<hex_hmac_digest>`
* **Payload Schema:**

```json
{
  "event": "PDF_READY | PDF_FAILED | QUIZ_PROGRESS | QUIZ_COMPLETED | QUIZ_FAILED",
  "room_id": "uuid-v4",
  "job_id": "uuid-v4",
  "timestamp": "2026-12-19T10:02:15Z",
  "data": {
    "document_id": "uuid-v4",
    "status": "READY | FAILED_SCANNED | FAILED_ERROR",
    "message": "PDF siap digunakan / PDF terdeteksi hasil scan tanpa teks.",
    "quiz_id": "uuid-v4",
    "validated_count": 20,
    "total_count": 50
  }
}
```

### 6.4 Entitas Inti Database (PostgreSQL + `pgvector`)

* `users`: `id`, `email`, `password_hash` / OAuth fields, `name`, `created_at`.
* `user_api_keys`: `id`, `user_id`, `provider` (`GEMINI` | `GROQ`), `encrypted_key` (bytea/text), `iv`, `auth_tag`, `updated_at`.
* `rooms`: `id`, `name`, `leader_id`, `doc_version` (integer default 1), `external_webhook_url` (nullable), `created_at`.
* `room_members`: `room_id`, `user_id`, `role` (`LEADER` | `MEMBER`), `joined_at`.
* `documents`: `id`, `room_id`, `file_name`, `object_key`, `page_count`, `status` (`PROCESSING` | `READY` | `FAILED_SCANNED` | `FAILED_ERROR`), `error_message`, `created_at`.
* `document_chunks`: `id`, `room_id`, `document_id`, `page_number`, `content`, `tsv` (`tsvector` generated + GIN index), `embedding` (`vector(N)` dengan HNSW index, di mana `N` mengikuti `EMBEDDING_DIMENSIONS`).
* `quizzes` & `quiz_questions`: metadata kuis (`status`, `total_questions`, `validated_questions`) serta detail soal (`question_text`, `options_json`, `correct_option`, `explanation`, `citation_source`, `citation_page`).

### 6.5 Kontrak Environment Variables

| Variabel | Service | Keterangan |
| :--- | :--- | :--- |
| `DATABASE_URL` | Core, Worker | Connection string PostgreSQL (`pgvector`). |
| `REDIS_URL` | Core, Worker | Connection string Redis 7 (beserta password). |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_REGION` | Core, Worker | Konfigurasi S3-Compatible Storage Backblaze B2 produksi. |
| `ENCRYPTION_MASTER_KEY` | Core, Worker | Shared 32-byte hex/base64 key untuk AES-256-GCM BYOK. |
| `WEBHOOK_SECRET` | Core, Worker | Shared secret untuk penandatanganan HMAC-SHA256 Internal Webhook. |
| `CORE_INTERNAL_WEBHOOK_URL` | Worker | URL internal Express (misal `http://coterie-core:4000/api/webhooks/coterie-worker`). |
| `EMBEDDING_PROVIDER`, `EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS` | Worker | Konfigurasi dinamis model embedding (diverifikasi terhadap model aktif Google AI saat implementasi, tidak di-hardcode). |
| `SERVER_GEMINI_API_KEY`, `SERVER_GROQ_API_KEY` | Worker | Fallback API key server untuk pengguna Mode Reguler. |

---

## 7. Standar Keamanan & Non-Functional Requirements (NFR)

* **Keamanan Akses (Anti-IDOR & RBAC):** Setiap permintaan REST dan event WebSocket wajib memverifikasi keanggotaan `user_id` di `room_id`, serta memvalidasi `role === 'LEADER'` untuk mutasi dokumen, kuis, dan pengaturan room.
* **Mitigasi Prompt Injection:** Seluruh potongan teks dari PDF yang dikirim ke LLM wajib dibungkus dalam tag `<source_material>...</source_material>` disertai instruksi sistem tegas untuk mengabaikan perintah apa pun di dalam dokumen.
* **Resiliensi & Fallback:** Jika penyedia LLM mengalami timeout atau HTTP `429 Rate Limit`, worker wajib menerapkan retry dengan *exponential backoff* atau berpindah ke penyedia cadangan.
* **Target Performa & Sumber Daya:**
  * Konsumsi RAM worker PDF `< 150 MB` saat memproses file hingga 100 halaman.
  * Respons RAG *cache hit* `< 50 ms`.
  * API upload dan trigger kuis non-blocking (`HTTP 202 Accepted`).

