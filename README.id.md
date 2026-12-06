<p align="center">
  <img src="docs/wordmark.svg" alt="beans-memory" width="520">
</p>

<p align="center">
  Coding agent kamu lupa setiap keputusan begitu sesi selesai.<br>
  beans-memory memberinya buku catatan lokal yang bisa dicari lagi nanti.<br>
  SQLite + FTS5. Satu file. Tanpa daemon, tanpa cloud, tanpa API key.
</p>

<p align="center">
  <a href="https://github.com/firasmpratama/beans-memory/tags"><img src="https://img.shields.io/github/v/tag/firasmpratama/beans-memory" alt="Tag terbaru"></a>
  <a href="https://www.npmjs.com/package/beans-memory"><img src="https://img.shields.io/npm/v/beans-memory" alt="Versi npm"></a>
  <a href="https://github.com/firasmpratama/beans-memory/actions/workflows/test.yml"><img src="https://github.com/firasmpratama/beans-memory/actions/workflows/test.yml/badge.svg?branch=main" alt="Status tes"></a>
  <a href="https://m8ven.ai/mcp/firasmpratama/beans-memory?s=readme"><img src="https://m8ven.ai/badge/mcp/firasmpratama/beans-memory?variant=verified" alt="M8ven Verified"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/firasmpratama/beans-memory" alt="Lisensi: MIT"></a>
  <a href="https://github.com/firasmpratama/beans-memory/stargazers"><img src="https://img.shields.io/github/stars/firasmpratama/beans-memory" alt="GitHub stars"></a>
  <img src="https://img.shields.io/github/last-commit/firasmpratama/beans-memory" alt="Commit terakhir">
  <img src="https://img.shields.io/badge/Bun-%3E%3D1.2-000000?logo=bun&logoColor=white" alt="Bun 1.2+">
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey" alt="Platform">
</p>

<p align="center">
  <a href="README.md">English</a> | Bahasa Indonesia
</p>

Agent bisa menyimpan catatan saat bekerja, mencarinya lagi nanti, dan menerima index kecil di awal setiap sesi. Agent juga bisa memakai task ledger kecil yang status `done`-nya berasal dari exit code command check. OpenCode menangkap prompt lewat plugin; Claude Code, Codex CLI, dan Gemini CLI memakai lifecycle hook.

<p align="center">
  <img src="assets/demo.gif" alt="Demo terminal: simpan catatan, cari, lalu tampilkan statistik memori" width="820">
</p>

**Ingat keputusannya, bukan seluruh transkrip.**

```
sesi 1   memory_note    "pakai provenance publish untuk rilis"  -> #12
sesi 2   memory_search  "publish"                               -> #12 ketemu
```

Agent menulis ringkasannya sendiri, jadi memori tidak menambah panggilan model. Pencarian memakai SQLite FTS5 dan BM25: tanpa embedding, tanpa API key. Semua tersimpan di satu file SQLite, tanpa daemon dan tanpa telemetri.

## Install

Butuh [Bun 1.2+](https://bun.sh). macOS, Linux, dan Windows didukung.

OpenCode, dua perintah:

```bash
bun add -g beans-memory
beans-memory install
```

Restart OpenCode setelah instalasi pertama.

<details>
<summary>Claude Code, Codex, Gemini CLI, Hermes, atau target manual</summary>

`install` menyalin skill bersama untuk OpenCode, Claude Code, Codex, dan Hermes, lalu mengonfigurasi MCP untuk klien yang terdeteksi: Codex, Gemini CLI, dan Hermes. Pilih target secara eksplisit kalau perlu:

```bash
beans-memory install --claude --codex --gemini --hermes
beans-memory install --all
beans-memory install --dry-run
beans-memory install --uninstall
```

`uninstall` menghapus blok, hook, MCP entry yang ditulis installer, dan loader OpenCode milik beans-memory. MCP Claude didaftarkan lewat command manual yang dicetak installer, jadi jalankan `claude mcp remove beans_memory` setelah uninstall. Skill bersama dan hook pengguna dibiarkan.

Config yang sudah ada tidak pernah ditimpa sembarangan. Kalau config target sudah mendefinisikan `beans-memory` tanpa blok terkelola, installer membiarkannya dan menampilkan snippet untuk ditempel manual.

</details>

Untuk menjalankan dari source, lihat [Mulai cepat dari source](#mulai-cepat-dari-source).

## Cara kerja

<p align="center">
  <img src="assets/architecture.svg" alt="Arsitektur: plugin OpenCode, server MCP, dan CLI berbagi satu core Bun yang membaca dan menulis file SQLite lokal dengan pencarian FTS5" width="820">
</p>

- **Plugin** mencatat prompt user, mencatat file yang disentuh tool edit/write, dan menyuntik 8 judul catatan terbaru sekali per sesi.
- **Hook** melakukan hal yang sama untuk Claude Code, Codex CLI, dan Gemini CLI; setiap hook gagal terbuka supaya agent host tetap jalan.
- **Tool** membuat agent bisa menulis dan mencari catatan permanen. Ringkasan ditulis oleh agent sendiri, jadi tidak ada panggilan model tambahan dan tidak ada worker latar.
- **Task ledger** menyimpan task dan exit code check di database yang sama; CLI plus tool plugin/MCP yang aman, dengan `force`/`rm` hanya di CLI.
- **MCP** membuka store yang sama untuk klien MCP mana pun (Claude Desktop, Cursor, skrip).
- **Pencarian** memakai SQLite FTS5: AND dulu, OR sebagai fallback, diurutkan dengan BM25.
- Semua gagal terbuka. Kalau database atau plugin rusak, OpenCode tetap jalan tanpa memory.

## Kebutuhan

- Salah satu klien:
  - OpenCode 2 untuk memakai plugin (hook dan tool in-process).
  - Klien stdio MCP apa pun untuk memakai server MCP: Claude Code, Codex, Gemini CLI, Hermes Agent, atau klien lain.
- Bun 1.2+ untuk CLI, server MCP, installer, importer, dan test. Plugin OpenCode berjalan di Bun bawaan OpenCode.
  - `curl -fsSL https://bun.sh/install | bash` di macOS/Linux, atau `powershell -c "irm bun.sh/install.ps1 | iex"` di Windows.
- macOS, Linux, atau Windows.

### Status platform

- macOS: sudah dites lokal.
- Linux: sudah dites di CI GitHub Actions (`ubuntu-latest`).
- Windows: sudah dites di CI GitHub Actions (`windows-latest`), belum di mesin Windows fisik.

Kalau Windows atau Linux bermasalah, buka issue: https://github.com/firasmpratama/beans-memory/issues. Kalau bisa memperbaiki, kirim pull request (merge request): https://github.com/firasmpratama/beans-memory/pulls.

## Mulai cepat dari source

Pakai ini kalau ingin menjalankan kode dari disk. Untuk instalasi biasa, pakai npm di atas.

```bash
git clone https://github.com/firasmpratama/beans-memory ~/tools/beans-memory
cd ~/tools/beans-memory
./install.sh
```

`install.sh` berjalan di macOS dan Linux. Di Windows, jalankan `bun src/cli.ts install --opencode` dari repo.

Restart OpenCode, lalu minta agent memanggil `memory_stats`. Di instalasi baru hasilnya nol catatan.

Script memasang loader plugin, membuat launcher CLI `beans-memory` kalau Bun tersedia, dan menyalin skill. Script tidak mengubah `opencode.json` dan tidak menyalakan service.

Tidak punya git? Unduh arsip source dari halaman Releases, ekstrak di lokasi permanen, lalu jalankan `./install.sh` di folder itu.

### Instalasi manual

<details>
<summary>Kalau mau memasang sendiri, atau script gagal</summary>

1. Simpan kode di lokasi permanen:

```bash
git clone https://github.com/firasmpratama/beans-memory ~/tools/beans-memory
cd ~/tools/beans-memory
bun test   # opsional, butuh Bun; memakai database sementara
```

2. Buat loader OpenCode:

```bash
mkdir -p ~/.config/opencode/plugins/memory
```

`~/.config/opencode/plugins/memory/index.ts`:

```ts
import { pathToFileURL } from "node:url";

const ENTRY = "/path/absolut/ke/beans-memory/src/plugin.ts";

const noop = {
  id: "memory",
  async setup() {
    return () => {};
  },
};

let plugin: unknown = noop;

try {
  const loaded = await import(pathToFileURL(ENTRY).href);
  if (loaded?.default?.setup) plugin = loaded.default;
} catch (error) {
  console.error("[memory] plugin tidak dimuat:", error);
}

export default plugin;
```

Ganti `ENTRY` dengan path sebenarnya. Pertahankan fallback: kalau kode ada di disk eksternal yang tidak ter-mount, OpenCode tetap start dengan memory nonaktif, bukan gagal.

Nama folder dan nama file bebas. OpenCode memuat file `.ts` apa pun di `~/.config/opencode/plugins/`.

3. Restart OpenCode.

4. Verifikasi. Minta agent memanggil `memory_stats`. Di instalasi baru hasilnya nol catatan. Kalau tool tidak muncul, lihat Troubleshooting.

Cek loader tanpa OpenCode, kalau Bun terpasang:

```bash
bun -e 'import("/path/absolut/ke/beans-memory/src/plugin.ts").then((m) => console.log(typeof m.default.setup))'
```

Hasilnya harus `function`. Error path atau import di sini juga akan membuat plugin gagal di OpenCode.

</details>

## Pemakaian

Tool yang didaftarkan plugin:

| Tool | Fungsi |
|---|---|
| `memory_note` | Simpan catatan: judul, isi, tipe, file, konsep |
| `memory_search` | Pencarian full-text, hasil ringkas berisi id |
| `memory_get` | Isi lengkap berdasarkan id |
| `memory_stats` | Jumlah catatan dan tanggal catatan terakhir |
| `memory_task_add` | Tambah task dengan check command atau manual |
| `memory_task_list` | Lihat task dan statusnya |
| `memory_task_check` | Jalankan check task pending/failed |
| `memory_task_report` | Ringkasan selesai/terbuka; jangan klaim selesai kalau masih terbuka |
| `memory_task_done` | Tutup task manual saja |
| `memory_projects` | Daftar project dengan jumlah catatan/prompt/sesi/task |
| `memory_backup` | Buat snapshot SQLite privat; tanpa argumen path |

Alur yang disarankan untuk agent: panggil `memory_note` setelah tugas yang menghasilkan keputusan, bugfix, atau temuan wiring yang tidak jelas dari kode. Cari dulu dengan `memory_search`, lalu ambil hanya baris yang perlu dengan `memory_get`.

Dengan panduan di `AGENTS.md`, agent sebaiknya menulis catatan singkat: apa yang berubah, kenapa, dan file mana yang penting.

## Server MCP (opsional)

Setelah `bun add -g beans-memory`, server juga tersedia sebagai `beans-memory-mcp` di PATH. Untuk klien yang menerima array command:

```jsonc
{ "command": ["beans-memory-mcp"] }
```

Untuk klien yang tidak bisa memuat plugin:

```jsonc
{
  "mcp": {
    "servers": {
      "beans_memory": {
        "type": "local",
        "command": ["/path/absolut/ke/bun", "/path/absolut/ke/beans-memory/src/mcp.ts"]
      }
    }
  }
}
```

- Server memakai JSON-RPC lewat stdio, satu pesan per baris.
- Tool: `memory_search`, `memory_get`, `memory_note`, `memory_stats`, `memory_projects`, `memory_backup`, dan `memory_task_add`, `memory_task_list`, `memory_task_check`, `memory_task_report`, `memory_task_done`.
- Pemilihan database: `MEMORY_DB`, kalau kosong `~/.local/share/beans-memory/memory.db`.
- Nama project: `MEMORY_PROJECT`, kalau kosong key direktori stabil seperti `api#1a2b3c4d`.

Contoh Claude Desktop:

```json
{
  "mcpServers": {
    "beans-memory": {
      "command": "/path/absolut/ke/bun",
      "args": ["/path/absolut/ke/beans-memory/src/mcp.ts"],
      "env": { "MEMORY_DB": "/Users/kamu/.local/share/beans-memory/memory.db" }
    }
  }
}
```

## CLI dan skill (opsional)

Store yang sama bisa dipakai tanpa registrasi tool. Install CLI global dari npm, lalu daftarkan plugin dan skill sekali:

```bash
bun add -g beans-memory
beans-memory install
beans-memory stats
```

Atau jalankan langsung dari repo:

```bash
bun src/cli.ts search "query" --limit 5
bun src/cli.ts get 12 13
bun src/cli.ts note --title "Judul" --type decision --body "Apa yang berubah dan kenapa"
bun src/cli.ts note --title "Judul" --stdin <<'EOF'
Isi multi-baris.
EOF
bun src/cli.ts recent --limit 5
bun src/cli.ts stats
bun src/cli.ts projects
```

Flag: `--limit`, `--type`, `--files a,b`, `--concepts x,y`, `--json`, `--db <path>`, `--project <name>`.

Pasang launcher ke PATH:

```bash
printf '#!/bin/sh\nexec /ABSOLUTE/PATH/TO/bun /ABSOLUTE/PATH/TO/beans-memory/src/cli.ts "$@"\n' \
  > ~/.local/bin/beans-memory
chmod +x ~/.local/bin/beans-memory
```

Skill di `skills/beans-memory/SKILL.md` mengajari agent kapan harus menjalankan perintah itu. Copy ke `~/.claude/skills/beans-memory/SKILL.md`; OpenCode dan Claude Code sama-sama membaca folder tersebut.

Kalau ingin skill sebagai satu-satunya jalur, set `MEMORY_TOOLS=off` sebelum OpenCode dijalankan. Hook plugin tetap menangkap prompt dan menyuntik konteks; tool plugin tidak didaftarkan.

## Hook auto-capture

OpenCode memakai plugin. `beans-memory install` menulis lifecycle hook untuk Claude Code, Codex CLI, dan Gemini CLI:

| Client | File hook | Event |
|---|---|---|
| Claude Code | `~/.claude/settings.json` | `SessionStart`, `UserPromptSubmit`, `PostToolUse` |
| Codex CLI | `~/.codex/hooks.json` | `SessionStart`, `UserPromptSubmit`, `PostToolUse` |
| Gemini CLI | `~/.gemini/settings.json` | `SessionStart`, `BeforeAgent`, `AfterTool` |

```bash
beans-memory install --claude --codex --gemini
```

Setiap hook memanggil `beans-memory hook --client ... --event ...`, yang:

- menyimpan prompt user dengan redaksi yang sama seperti plugin OpenCode;
- mencatat path dari tool edit/write;
- menyuntik judul catatan terbaru di awal sesi.

Codex meminta kamu review dan trust hook baru lewat `/hooks`. Installer juga menambahkan folder database beans-memory ke `sandbox_workspace_write.writable_roots` Codex; tanpa itu sandbox memblokir hook saat membuka SQLite. Folder itu juga berisi backup; hapus writable root kalau tidak ingin Codex bisa menulis ke sana. Client desktop tanpa hook prompt, seperti Claude Desktop, bisa memakai tool MCP tapi tidak bisa auto-capture.

## Task ledger (opsional)

Task baru berstatus `passed` kalau command check-nya exit `0`. Ledger tersedia lewat CLI, plugin, dan MCP; `force` dan `rm` hanya di CLI.

```bash
beans-memory task add "Test lulus" --check "bun test"
beans-memory task add "Telepon akuntan" --manual
beans-memory task check
beans-memory task report
```

- `check` berjalan di direktori yang dicatat saat task ditambahkan.
- `task done <id>` menutup task `--manual`. Task ber-check harus di-check ulang atau di-force.
- `task force <id> --reason "..."` menandai task `forced` dan menyimpan alasannya.
- `report` exit non-zero selama masih ada task terbuka.
- Command check berjalan dengan hak user kamu. Exit `0` membuktikan command jalan, bukan pekerjaan benar.

Lima tool task yang sama tersedia lewat plugin dan server MCP: add, list, check, report, dan done manual. `force` dan `rm` tetap hanya di CLI supaya agent tidak bisa melewati verifikasi atau menghapus riwayat.

## Agent lain

Server MCP bisa dipakai klien apa pun yang mendukung stdio MCP. Semua agent di mesin yang sama berbagi satu database, jadi catatan dari Claude Code terlihat di Codex, Gemini CLI, dan OpenCode.

`beans-memory install --all` menulis config ini otomatis kalau key belum ada atau blok terkelola sudah ada. Kalau `MEMORY_DB` diset, installer menulis path hasil resolve ke command hook dan config MCP, dan loader OpenCode memakai path itu sebagai fallback saat environment variable tidak ada. Jalankan ulang install setelah path berubah. File siap pakai di `examples/` untuk setup manual; ganti `/ABSOLUTE/PATH/TO/` dengan path sebenarnya.

### Claude Code

```bash
claude mcp add --scope user --transport stdio beans_memory -- \
  /ABSOLUTE/PATH/TO/bun /ABSOLUTE/PATH/TO/beans-memory/src/mcp.ts
```

Atau copy `examples/claude-code.mcp.json` ke `.mcp.json` di root project untuk server ber-scope project yang bisa dipakai satu tim.

Nama tool diberi prefix: `mcp__beans_memory__memory_search`.

### Codex

Gabungkan `examples/codex.config.toml` ke `~/.codex/config.toml`. Untuk scope project, pakai `.codex/config.toml` di dalam project yang sudah dipercaya.

### Gemini CLI

```bash
gemini mcp add -s user beans-memory \
  /ABSOLUTE/PATH/TO/bun /ABSOLUTE/PATH/TO/beans-memory/src/mcp.ts
```

Atau gabungkan `examples/gemini.settings.json` ke `~/.gemini/settings.json`.

Pertahankan tanda hubung di nama server (`beans-memory`). Gemini menyusun nama tool sebagai `mcp_<server>_<tool>` dan parser policy-nya memecah pada underscore pertama, jadi underscore di nama server merusak aturan wildcard.

### Beri tahu agent cara memakainya

Config hanya membuka tool. Tambahkan `examples/memory-instructions.md` ke file instruksi agent: `CLAUDE.md`, `AGENTS.md`, atau `GEMINI.md`.

## Data

Lokasi default:

```
~/.local/share/beans-memory/memory.db
```

Di Windows path yang sama menjadi `%USERPROFILE%\.local\share\beans-memory\memory.db`.

Ubah dengan `MEMORY_DB=/path/ke/memory.db`. Semua project memakai satu file; kolom `project` yang memisahkan. Key project menggabungkan nama folder dengan hash pendek path absolut, jadi `~/work/api` dan `~/personal/api` tetap terpisah.

Kalau repository dipindah, hubungkan key lama ke key baru tanpa menyalin baris:

```bash
beans-memory project link <key-lama> <key-baru>
beans-memory project list
beans-memory project unlink <key-lama>
```

Paksa satu nama project untuk direktori ini, dipakai bersama oleh CLI, plugin, MCP, dan hook:

```bash
beans-memory project use <nama>
beans-memory project reset
beans-memory project overrides
```

Alias berlaku untuk pencarian memory, catatan terbaru, context, stats, dan task ledger.

Backup memakai snapshot SQLite yang konsisten, bukan copy file mentah:

```bash
beans-memory backup
```

File ditulis di `<db dir>/backups/`, mode `0600`. Tool agent `memory_backup` memakai folder yang sama dan tidak menerima path tujuan.

```bash
beans-memory backup list
beans-memory backup prune --keep 5
beans-memory backup prune --keep 2 --include-pre-import
```

`prune` menghapus snapshot manual/auto yang lama. Folder `pre-import/` hanya disentuh kalau `--include-pre-import` diberikan.

Import snapshot dengan dry-run dulu:

```bash
beans-memory import --from /path/ke/backup.db
beans-memory import --from /path/ke/backup.db --apply
```

Import adalah merge satu arah. Tidak menghapus atau mengganti baris yang ada. Sebelum apply, dibuat safety backup di `backups/pre-import/`. Prompt dan task opt-in:

```bash
beans-memory import --from backup.db --with-prompts --with-tasks --apply
```

Alias project diimpor secara default. Override project berisi path absolut, jadi hanya diimpor dengan `--with-overrides` dan hanya kalau direktorinya masih ada:

```bash
beans-memory import --from backup.db --with-overrides --apply
```

Command check task dicetak saat dry-run tapi tidak pernah dijalankan oleh import. Import hanya lewat CLI; bukan tool MCP/plugin. Baca [SECURITY.md](SECURITY.md) sebelum import backup yang tidak tepercaya.

Reset: hentikan OpenCode, hapus file, jalankan lagi. Skema dibuat ulang dalam keadaan kosong.

Timestamp disimpan dalam UTC dan ditampilkan dalam waktu lokal.

## Import dari claude-mem (opsional)

Kalau punya `~/.claude-mem/claude-mem.db` lama:

```bash
cd /path/ke/beans-memory

# observasi; baris bertipe discovery dilewati secara default
bun src/import-claude-mem-db.ts --dry-run
bun src/import-claude-mem-db.ts

# ringkasan sesi dan prompt historis
bun src/import-claude-mem-extras.ts --dry-run
bun src/import-claude-mem-extras.ts
```

Flag: `--source`, `--db`, `--project`, `--include-discovery`, `--dry-run`.

Untuk memindahkan database dari versi lama project ini:

```bash
bun src/migrate-legacy-db.ts --from /lama/memory.db
```

## Keamanan

- Data tetap di mesin ini. Tidak ada panggilan jaringan, tidak ada telemetri.
- Catatan disimpan apa adanya. Tidak ada redaksi rahasia pada catatan. Jangan simpan token, password, atau isi `.env` ke dalam catatan.
- Prompt yang ditangkap otomatis diredaksi untuk pola rahasia umum: API key OpenAI/GitHub/AWS/Google, webhook Slack/Discord, JWT, blok private key, kredensial di URL, header `Authorization`, dan pola `password=` / `token:`. Redaksi ini tidak lengkap, jadi tetap jangan menempelkan rahasia ke chat.
- Command check pada task ledger berjalan sebagai shell command dengan hak user kamu. Tambahkan hanya command yang kamu sendiri berani jalankan.
- Backup berisi semua project, prompt, catatan, dan task. File ditulis `0600`, dan `memory_backup` tidak pernah menerima path dari agent.
- Perlakukan backup yang di-import sebagai input tidak tepercaya. Catatan hasil import bisa masuk context berikutnya, dan task hasil import bisa membawa `check_cmd`. Import hanya lewat CLI, dry-run default, prompt/task opt-in.
- Database bisa dibaca proses apa pun yang berjalan sebagai user kamu. Perlakukan seperti file catatan, bukan vault.
- Permission file diset `0600` di macOS dan Linux. Di Windows database mengikuti ACL profil user.
- Laporkan kerentanan lewat [pelaporan privat GitHub](https://github.com/firasmpratama/beans-memory/security/advisories/new), bukan issue publik. Lihat [SECURITY.md](SECURITY.md) untuk isi laporan.

## Troubleshooting

Jalankan `beans-memory doctor` lebih dulu. Perintah ini menampilkan path database, versi schema, jumlah project, backup terbaru, dan error hook terakhir. Database lama yang belum punya tabel `prompts`, `sessions`, atau `tasks` tetap bisa dibaca tanpa gagal.

- `memory_stats` tidak muncul setelah restart: cek path `ENTRY` di loader dan jalankan pengecekan `bun -e` di atas. OpenCode mencatat error loader di `~/.local/share/opencode/log/opencode.log`.
- Plugin diam saja: loader menangkap error import, biasanya karena kode ada di disk yang tidak ter-mount. Mount lalu restart.
- `Cannot use import statement outside a module`: buat `~/.config/opencode/plugins/package.json` berisi `{"type":"module"}`.
- `database is locked`: ada proses lain yang menulis. Tutup agent lain atau tunggu; database memakai WAL dengan busy timeout 5 detik.
- Permission denied pada database: file `0600` dan folder `0700` memang disengaja. Jalankan sebagai user yang membuatnya.

## Keterbatasan

- Pencarian hanya kata kunci, tanpa embedding.
- Tidak ada ringkasan otomatis. Catatan hanya ada kalau agent menulisnya.
- Injeksi konteks hanya index singkat (8 judul), bukan isi lengkap.
- Identitas project memakai key direktori (nama folder plus hash pendek path). Catatan lama tanpa sesi diambil alih kalau nama folder itu tidak dipakai direktori lain; folder pertama dengan nama itu yang membuka database akan menerimanya. Kalau namanya dipakai lebih dari satu direktori, catatan tetap memakai key basename lama; `beans-memory projects` menampilkan keduanya, dan `--project <key-lama>` membaca baris lama.
- Task ledger menyimpan status check, bukan seluruh output command; hanya 4000 karakter terakhir yang disimpan.
- Check yang lulus membuktikan command exit `0` untuk file saat itu. Bukan bukti pekerjaan benar.
- Satu pengguna, satu mesin. Tanpa sinkronisasi.
- SQLite diakses oleh proses plugin dan proses MCP. Mode WAL plus busy timeout 5 detik menangani itu; penulisan konkuren berat bukan target desain.

## Hasil test

Setiap push dan pull request menjalankan typecheck dan test di Linux dan Windows.

| Pemeriksaan | Perintah | Cakupan |
|-------------|----------|---------|
| Typecheck | `bun run typecheck` | semua file di `src/` |
| Test | `bun test` | 168 test di 21 file |
| Matrix platform | GitHub Actions | `ubuntu-latest`, `windows-latest` |

Status: [workflow test](https://github.com/firasmpratama/beans-memory/actions/workflows/test.yml). Jumlahnya bertambah saat ada test baru; jalankan `bun test` untuk angka terkini.

## Development

Install dependency dev sekali, lalu pakai script:

```bash
bun install
bun test
bun run typecheck
bun run test:coverage
```

Setiap file di `src/` punya minimal satu test, termasuk entrypoint CLI dan script. Jalankan `bun test` untuk jumlah terbaru.

`bun run test:coverage` memakai coverage in-process Bun. Test CLI, MCP, dan importer menjalankan proses anak, jadi file-file itu tidak muncul di tabel coverage. Anggap persentasenya sebagai coverage sebagian modul, bukan coverage seluruh proyek.

Lihat [CONTRIBUTING.md](CONTRIBUTING.md) untuk setup dan aturan review, serta [CHANGELOG.md](CHANGELOG.md) untuk riwayat rilis.

## Struktur

```
assets/architecture.svg     diagram arsitektur untuk README
assets/demo.tape            skrip VHS untuk merekam assets/demo.gif
assets/demo.gif             demo terminal
src/db.ts                   skema, FTS5, migrasi
src/hash.ts                 hash observasi/konten bersama
src/project.ts              key project berbasis direktori dan migrasi legacy
src/context.ts              formatter konteks sesi bersama
src/hooks.ts                handler hook Claude Code, Codex CLI, Gemini CLI
src/backup.ts               snapshot SQLite dan folder backup privat
src/import-backup.ts        import dry-run/merge dari snapshot SQLite
src/projects.ts             hitungan project lintas tabel memory
src/admin-tools.ts          tool memory_projects dan memory_backup
src/diagnostics.ts          log error hook dan dukungan doctor
src/tasks.ts                task ledger: check, task manual, report
src/task-tools.ts           schema tool task bersama untuk plugin dan MCP
src/repo.ts                 query: sesi, prompt, observasi, pencarian
src/plugin.ts               plugin OpenCode: hook dan tool
src/mcp.ts                  server MCP stdio
src/cli.ts                  CLI untuk pemakaian lewat skill
src/install.ts              installer multi-agent: opencode, claude, codex, gemini, hermes
src/time.ts                 format UTC ke waktu lokal
src/redact.ts               redaksi rahasia untuk prompt yang ditangkap
src/rehash.ts               migrasi hash sekali jalan
src/redact-prompts.ts       redaksi baris prompt lama
src/import-claude-mem-db.ts import observasi dari claude-mem
src/import-claude-mem-extras.ts import ringkasan dan prompt
src/migrate-legacy-db.ts    salin database beans-memory versi lama
skills/beans-memory/        skill agent untuk CLI
test/                       bun test: repo, edge, project, hooks, task, backup/import, plugin, import, installer, artifact, rehash, time, MCP, CLI, redaksi
```

## Uninstall

1. Hapus `~/.config/opencode/plugins/memory/`.
2. Hapus entri `beans_memory` dari `opencode.json` kalau pernah ditambahkan.
3. Hapus `~/.local/share/beans-memory/` kalau catatan tidak ingin disimpan.

## Lisensi

MIT. Lihat [LICENSE](LICENSE).
