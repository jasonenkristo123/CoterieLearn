# Product Requirements Document (PRD) — CoterieLearn (V1 MVP)

> **Catatan untuk AI Assistant / Developer:** Dokumen ini adalah *single source of truth* untuk arsitektur, kontrak data, alur sistem, dan standar keamanan **CoterieLearn**. Setiap implementasi fitur baru wajib mematuhi batasan arsitektur, RBAC, dan *security checklist* di bawah ini.

---

## 1. Ringkasan Produk

* **Nama Produk:** CoterieLearn
* **Tagline:** Collaborative AI-Powered Study Room Platform
* **Tujuan:** Menyediakan ruang belajar kolaboratif bagi mahasiswa untuk mengolah materi perkuliahan skala besar (6–15 PDF @ 50–100 halaman) menjadi diskusi kelompok *real-time*, tanya jawab berbasis RAG dengan sitasi halaman akurat, serta generator paket kuis tervalidasi hingga 50 soal.
* **Ruang Lingkup V1 (MVP):**
  * Autentikasi (Email/Password Argon2id + Cookie JWT/Refresh Token Rotation + Google OAuth).
  * Two-Tier RBAC: Platform (`USER` vs `ADMIN`) dan Room (`LEADER` vs `MEMBER`).
  * Manajemen Coterie Room & Unggah Multi-PDF dengan *memory-safe streaming* (<150 MB RAM).
  * Hybrid Search Native RAG (`pgvector` HNSW + PostgreSQL `tsvector` GIN + RRF) dengan sitasi halaman dan *cache* Redis.
  * Grup Chat *Real-Time* (Socket.IO) + *Sliding Window Memory* (6 pesan terakhir di Redis).
  * BYOK (Bring Your Own Key) untuk API Gemini/Groq terenkripsi AES-256-GCM.
  * LangGraph Batch Quiz Generator (5 × 10 soal) dengan validasi dua *node* + *live progress* via WebSocket.
  * Admin Dashboard sederhana (statistik *user*, *room*, dan dokumen).
* **Ditunda ke V1.1:** External Webhook (Discord/Telegram), widget Coterie Guide, fitur Flashcard, dan *Running Summary* otomatis.

---

## 2. Tech Stack & Infrastruktur

| Layer | Teknologi | Lingkungan Lokal | Produksi (Hybrid \$0 / Azure Student) |
| :--- | :--- | :--- | :--- |
| **Frontend (`apps/web`)** | Next.js (App Router, TypeScript, Tailwind) | `localhost:3000` | Vercel (Hobby Free) |
| **Core & App Gateway (`apps/core`)** | Express 5 (TypeScript), Socket.IO, Drizzle ORM + Raw SQL | `localhost:4000` | Azure VM (Docker Compose) |
| **AI Worker (`apps/ai-worker`)** | Python 3.11+, FastAPI, PyMuPDF (`fitz`), LangGraph, `google-genai`, `groq` | `localhost:8000` | Azure VM (Docker Compose) |
| **Edge Reverse Proxy** | Caddy (Auto-HTTPS & WebSocket Proxy) | \- | Azure VM (Docker Compose) |
| **Database** | PostgreSQL 16 + `pgvector` + `pgcrypto` | Docker (`localhost:5433`) | Neon (Free Tier) |
| **Cache & Message Queue** | Redis 7 / Valkey (Streams, List, Hash) | Docker (`localhost:6379`) | Aiven for Valkey (Free 1 GB) |
| **Object Storage (S3)** | S3-Compatible API (`@aws-sdk/client-s3` & `boto3`) | Backblaze B2 (`coterie-pdfs-dev`) | Backblaze B2 (`coterie-pdfs-prod`) |

---

## 3. Arsitektur & Alur System Design

### 3.1 Pola API Gateway (Two-Layer Gateway)

1. **Edge Layer (Caddy di Produksi):** Menangani terminasi TLS/HTTPS otomatis, kompresi, dan meneruskan trafik ke `apps/core`. `apps/ai-worker` **tidak diekspos ke internet publik** (hanya dapat diakses via *internal Docker network*).
2. **Application API Gateway / BFF (`apps/core`):** Satu-satunya pintu masuk bagi `apps/web`. Bertanggung jawab atas autentikasi, otorisasi RBAC/IDOR, validasi input, *rate limiting*, manajemen WebSocket, dan orkestrasi tugas ke `apps/ai-worker`.

### 3.2 Alur End-to-End Utama

#### A. Unggah & Indexing PDF (Asinkron — Memory-Safe)

1. `LEADER` mengunggah file PDF ke `apps/core` (`POST /api/rooms/:roomId/documents`).
2. `apps/core` memvalidasi *magic bytes* `%PDF-`, ukuran file, kuota (maks 3 PDF tanpa BYOK; maks 15 PDF dengan BYOK), lalu mengunggah file ke Backblaze B2 dengan *key* berbasis UUID.
3. `apps/core` menyimpan metadata ke tabel `documents` (status `PENDING`), mendorong *job* ke Redis Stream `coterie:stream:pdf_ingestion` (`XADD ... MAXLEN ~ 1000` agar memori Redis tidak penuh), dan langsung membalas `HTTP 202 Accepted`.
4. `apps/ai-worker` membaca stream (`XREADGROUP`, `concurrency = 1`), mengunduh PDF dari Backblaze B2, dan mengekstrak teks *page-by-page* menggunakan PyMuPDF (`del page` tiap iterasi agar RAM < 150 MB).
   * **Scanned PDF Guard:** Jika total karakter valid hasil ekstraksi terlalu sedikit/kosong (PDF hasil scan gambar), hentikan proses, kirim webhook status `FAILED` beserta `error_message` informatif, lalu `XACK`.
   * **Chunking & Embedding:** Potong *chunk* (\~500–800 karakter, *overlap* 100), buat *embedding* per 20 *chunk* dengan `output_dimensionality=768` (sesuai kolom `vector(768)`), lalu simpan ke `document_chunks`.
5. Setelah selesai, `apps/ai-worker` mengirim **Internal Webhook** (`POST /api/webhooks/coterie-worker`) bertanda tangan HMAC-SHA256 ke `apps/core`.
6. `apps/core` memperbarui status dokumen jadi `READY`, menaikkan `rooms.doc_version = doc_version + 1` (*cache busting*), dan menyiarkan *event* `pdf:status_updated` via Socket.IO ke anggota *room*.

#### B. Tanya Jawab `@Coterie` (Sinkron — Native RAG)

1. Anggota mengirim pertanyaan ke `apps/core` (via REST atau Socket.IO).
2. `apps/core` memverifikasi keanggotaan `room_id`, menormalisasi pertanyaan (*lowercase*, *trim*), lalu mengecek Redis Cache: `coterie:cache:rag:{room_id}:v{doc_version}:{sha256_query}`.
3. Jika *cache miss*, `apps/core` memanggil `POST http://ai-worker:8000/internal/rag/query` dengan header HMAC-SHA256.
4. `apps/ai-worker` menjalankan **Hybrid Search** di PostgreSQL (Cosine Similarity `pgvector` + Full-Text Search `tsvector` digabung via Reciprocal Rank Fusion), mengambil maksimal 5 *chunk* terbaik + 6 pesan terakhir dari Redis List (`coterie:room:{id}:history`), membungkus konteks dalam tag `<source_material>`, lalu memanggil LLM (Gemini/Groq) wajib dengan sitasi `[Nama File, Hal. X]`.
5. Jawaban disimpan ke Redis Cache (TTL 24 jam) dan dikirim kembali ke pengguna.

#### C. Generator 50 Soal Kuis (Asinkron — LangGraph)

1. `LEADER` memicu pembuatan kuis (`POST /api/rooms/:roomId/quizzes`). Tanpa BYOK maks 15 soal; dengan BYOK maks 50 soal.
2. `apps/core` memasukkan *job* ke Redis Stream `coterie:stream:quiz_gen` (`XADD ... MAXLEN ~ 1000`).
3. `apps/ai-worker` membagi *chunk* secara merata dari seluruh PDF terpilih (*Map Phase*), lalu menjalankan 5 *batch* berurutan (10 soal/*batch*) di **LangGraph**:
   * **Node Generator (Groq Llama 3.3 70B):** Menghasilkan 10 soal terstruktur (JSON).
   * **Node Fact-Checker (Gemini Flash):** Memverifikasi akurasi kunci jawaban terhadap teks PDF sumber. Jika terdeteksi halusinasi, *loop* perbaikan maksimal 1 kali.
4. Tiap selesai 1 *batch*, *worker* mengirim *Internal Webhook* progres (`10/50`, `20/50`, dst.) ke `apps/core` untuk disiarkan via Socket.IO (`quiz:progress`), lalu jeda `sleep(4)` detik agar aman dari *rate limit* API.

---

## 4. Kontrak Data (Database & Redis)

* **Tabel Utama PostgreSQL:** `users` (dengan kolom `role`: `USER`/`ADMIN`), `oauth_accounts`, `refresh_tokens` (hash SHA-256 + `family_id`), `user_api_keys` (AES-256-GCM), `rooms` (dengan `doc_version`), `room_members` (`LEADER`/`MEMBER`), `documents`, `document_chunks` (`vector(768)` — wajib `output_dimensionality=768` saat generate embedding + `tsvector`), `messages`, `quizzes`, `quiz_questions`, `quiz_attempts`.
* **Struktur Kunci Redis:**
  * Stream PDF: `coterie:stream:pdf_ingestion` (gunakan `MAXLEN ~ 1000` saat `XADD`)
  * Stream Kuis: `coterie:stream:quiz_gen` (gunakan `MAXLEN ~ 1000` saat `XADD`)
  * RAG Cache: `coterie:cache:rag:{room_id}:v{doc_version}:{sha256_query}`
  * Chat Memory: `coterie:room:{room_id}:history` (Redis List, `LTRIM -6 -1`)

---

## 5. Security Requirements (Wajib Diimplementasikan)

1. **Password & Session:**
   * Password di-*hash* dengan **Argon2id**.
   * `access_token` (JWT 15 menit) dan `refresh_token` (opaque 7–14 hari, disimpan sebagai hash SHA-256 di DB) dikirim via Cookie `HttpOnly; Secure; SameSite=Lax` (gunakan *same-site* custom domain seperti `coterielearn.com` & `api.coterielearn.com`, atau Next.js proxy/rewrites di produksi agar tidak terblokir sebagai *third-party cookie*; hindari mengandalkan `SameSite=None` lintas domain berbeda).
   * Deteksi *Refresh Token Reuse* menggunakan `family_id`: jika token lama yang sudah dirotasi dipakai lagi, cabut seluruh sesi pada *family* tersebut.
2. **Proteksi CSRF (Wajib karena Cookie-based Auth):**
   * Terapkan **Double Submit Cookie Pattern** (`csrf-csrf`) dengan header `x-csrf-token` pada seluruh *endpoint* mutasi (`POST`, `PUT`, `PATCH`, `DELETE`).
   * Sediakan endpoint `GET /api/auth/csrf-token` yang mengembalikan token CSRF via JSON (tidak bergantung pada pembacaan `document.cookie` lintas subdomain/domain).
   * Terapkan *Origin Check Middleware* yang menolak mutasi jika header `Origin` tidak cocok dengan `WEB_ORIGIN`.
3. **RBAC & Anti-IDOR:**
   * Setiap *endpoint* REST dan *event* WebSocket wajib memeriksa keanggotaan `user_id` di `room_members`.
   * Aksi unggah/hapus PDF dan pembuatan kuis wajib memeriksa `role === 'LEADER'` (balas `403 Forbidden` jika bukan).
   * Kueri RAG di `document_chunks` wajib menyertakan `WHERE room_id = $1`.
4. **Enkripsi BYOK (AES-256-GCM):**
   * API Key pengguna dienkripsi di `apps/core` sebelum masuk DB. Jangan pernah mengirim *plaintext* API key lewat Redis Streams; `apps/ai-worker` mengambil *ciphertext* dari DB dan mendekripsinya di memori sesaat sebelum memanggil LLM.
5. **Komunikasi Internal (HMAC-SHA256 + Anti-Replay):**
   * Semua komunikasi HTTP antara `apps/core` dan `apps/ai-worker` wajib menyertakan header `X-Coterie-Timestamp` dan `X-Coterie-Signature` (`HMAC-SHA256(timestamp + "." + rawBody, WEBHOOK_SECRET)`).
   * Verifikasi wajib memakai **`rawBody` (raw bytes)** sebelum parsing JSON (misal simpan `req.rawBody` lewat opsi `verify` di `express.json()`), bukan hasil `JSON.stringify(req.body)`.
   * Tolak *request* jika selisih waktu > 5 menit dan gunakan `timingSafeEqual` / `hmac.compare_digest`.
6. **Validasi Input, File, & Logging:**
   * Validasi ketat `body`, `params`, dan `query` menggunakan **Zod `.strict()`** (mencegah *Mass Assignment*).
   * Validasi unggahan PDF menggunakan **Magic Bytes (`%PDF-`)** dan penamaan objek S3 menggunakan UUID.
   * *Tiered Rate Limiting* berbasis Redis (ketat untuk `/auth/login`, `/upload`, `/quizzes`).
   * *Structured Logging* dengan **Pino** disertai *redaction* otomatis untuk `cookie`, `authorization`, `password`, dan `apiKey`.
   * Mitigasi *Prompt Injection* dengan membungkus teks PDF dalam `<source_material>...</source_material>`.