# scntranslate — KrKrZ .scn Batch LLM Translator

Translate KirikiriZ visual novel script files from Japanese to English using a local
OpenAI-compatible LLM (Ollama, LM Studio, vLLM, etc.). The tool extracts strings
from `.scn`/`.scm` files, sends them in configurable batches to your LLM, caches
every translation in SQLite, and serializes results back into the original binary
format with atomic writes. Runs entirely offline.

## Installation

```bash
git clone https://github.com/respectZ/scntranslate.git
cd scntranslate
npm install
npm run build
npm link
```

The `npm link` step makes `scntranslate` available globally on your PATH. Skip it
if you prefer to run via `node bin/scntranslate`.

## Quickstart

### 1. Create config.yaml

```bash
cp config.example.yaml config.yaml
```

Edit `config.yaml` and set `llm.model` to the model you want to use. All other
fields have sensible defaults (Ollama on localhost, 4 concurrent requests, 15
strings per batch).

### 2. Set up your API key

Create a `.env` file:

```
LLM_API_KEY=ollama
```

For local Ollama the key can be anything (Ollama ignores it). For cloud
providers, set the actual key. The config uses `${LLM_API_KEY}` syntax to
reference environment variables.

### 3. Extract strings for inspection (optional)

```bash
scntranslate extract your-file.scn --out strings.json
```

Writes every string in the file to a JSON array with `id` and `text` fields. You
can inspect, post-edit, and later repack using the `pack` command.

### 4. Translate a file (or a whole directory)

```bash
# Single file
scntranslate translate your-file.scn

# Whole directory (recursive, all .scn/.scm files)
scntranslate batch ./game-data
```

Output lands in `out/` by default. Progress and summary are printed to stderr.
Translations are cached in `.scntranslate/cache.sqlite` — re-running skips
already-translated strings.

### 5. Create a glossary (recommended)

```bash
cp glossary.example.yaml glossary.yaml
```

Edit `glossary.yaml` with character names and terminology. The LLM receives only
entries whose source text appears in the current batch. Reference it from
`config.yaml`:

```yaml
glossary:
  file: glossary.yaml
```

## Commands

| Command                                                                                 | Description                                              |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `extract <file> [--out <path>] [--no-reorder]`                                          | Dump all strings to JSON                                 |
| `validate <file>`                                                                       | Check structural integrity of a .scn file                |
| `translate <file> [--config <path>] [--no-reorder] [--out <path>] [--cache-dir <path>]` | Translate a single .scn file via LLM                     |
| `batch <dir> [--config <path>] [--no-reorder] [--out <path>] [--cache-dir <path>]`      | Recursively translate all .scn/.scm files in a directory |
| `pack <file> --strings <path> [--out <path>] [--no-reorder]`                            | Rebuild .scn from translated JSON                        |

### extract

```
scntranslate extract <file> [options]
```

Writes strings to stdout (JSON array) or to a file. By default strings are
reordered to narrative (logical) order as determined by the bytecode instruction
stream. Use `--no-reorder` to keep the original table order.

Examples:

```bash
# Print to stdout
scntranslate extract data.scn

# Write to file
scntranslate extract data.scn --out strings.json
```

### validate

```
scntranslate validate <file>
```

Checks that the file has a valid PSB/MDF header, string count > 0, all header
offsets are within bounds, and a full round-trip (extract→serialize→re-extract)
succeeds. Exits 0 on success.

Example:

```bash
scntranslate validate data.scn
```

### translate

```
scntranslate translate <file> [options]
```

The main translation pipeline. Extracts strings, reorders to narrative order,
sends batches to the LLM with concurrency control, caches results, and writes
the translated file.

Options:

- `--config <path>` — Path to config.yaml (default: `config.yaml` in CWD)
- `--no-reorder` — Skip narrative reordering, keep table order
- `--out <path>` — Custom output path (default: `out/<basename>`)
- `--cache-dir <path>` — Override the cache directory from config

Examples:

```bash
# Basic usage
scntranslate translate data.scn

# Custom config and output
scntranslate translate data.scn --config my-config.yaml --out translated/data.scn

# Skip reorder (faster, but line order may be scrambled)
scntranslate translate data.scn --no-reorder
```

### batch

```
scntranslate batch <dir> [options]
```

Recursively finds all `.scn` and `.scm` files under a directory (skipping hidden
files and symlinks) and runs the translate pipeline on each one sequentially.
Files are sorted alphabetically. A single shared cache is used across all files
so repeated runs are much faster. Each file gets a progress line with string
count, newly translated count, and any errors.

Options:

- `--config <path>` — Path to config.yaml (default: `config.yaml` in CWD)
- `--no-reorder` — Skip narrative reordering for all files
- `--out <path>` — Output directory (default: `<dir>` paths mirrored under config's outputDir)
- `--cache-dir <path>` — Override the cache directory from config

Examples:

```bash
# Translate everything under a directory
scntranslate batch ./game-data

# Custom output directory
scntranslate batch ./game-data --out ./translated

# Skip reorder for faster batch processing
scntranslate batch ./game-data --no-reorder
```

### pack

```
scntranslate pack <file> --strings <path> [options]
```

Rebuilds a `.scn` file by replacing strings with those from a JSON file. The
original file provides the binary structure and metadata. The JSON must be an
array of `{id, text}` objects covering all string slots (no gaps).

Options:

- `--strings <path>` — Path to JSON strings file (required)
- `--out <path>` — Output path (default: `out/<basename>`)
- `--no-reorder` — Strings JSON is in table order

Examples:

```bash
# Repack with translated strings
scntranslate pack data.scn --strings translated.json --out data-en.scn
```

## Configuration

Config is loaded from `config.yaml` in the current directory. Only `llm.model`
is required — all other fields have defaults.

### config.yaml reference

```yaml
llm:
  baseURL: http://localhost:11434/v1 # OpenAI-compatible endpoint
  model: qwen2.5:14b # (required) model name
  apiKey: ollama # or ${LLM_API_KEY} from .env
  concurrency: 4 # max parallel LLM requests
  requestTimeoutMs: 120000 # per-request timeout
  maxRetries: 3 # retries on 429/5xx/network errors
  temperature: 0.3 # generation temperature

translation:
  source: ja # source language code
  target: en # target language code
  batchSize: 15 # strings per LLM request
  skipIfNoCJK: true # skip non-CJK strings
  retryPolicy: retry-skip-abort # error handling strategy

paths:
  outputDir: out # translated file output
  cacheDir: .scntranslate # SQLite cache location


# Optional sections:
# glossary:
#   file: glossary.yaml                # path to glossary file
# prompts:
#   systemFile: prompts/custom.txt     # custom system prompt override
```

Environment variables in the config (`${VAR_NAME}`) are resolved from `.env` and
`process.env`.

## Glossary

The glossary file (`glossary.yaml`) keeps character names and terminology
consistent across all translations. Two sections:

```yaml
characters:
  咲來:
    en: Saki
    note: "female protagonist, 17"

terms:
  センパイ:
    en: senpai
    note: "keep as honorific"
```

Each entry requires an `en` field. The optional `note` is included in the LLM
prompt as context. Only entries whose source text appears in the current batch
are sent to the LLM (dynamic filtering via substring match). The glossary is
optional — omit it and translations work fine, just without name consistency
guarantees.

## Custom System Prompt

You can override the default system prompt by creating a custom prompt file and
referencing it in config:

```yaml
prompts:
  systemFile: prompts/my-prompt.txt
```

The prompt file supports four placeholders that are filled at runtime:

- `{source_language}` — e.g. "ja"
- `{target_language}` — e.g. "en"
- `{character_glossary}` — matched character entries or "No character names in this batch."
- `{terminology_glossary}` — matched terms or "No specialized terms in this batch."

See `prompts/default-system.txt` for the bundled default.

## Troubleshooting

**"Unrecognized file format"**
The file is not a valid KirikiriZ `.scn` or `.scm` file. Only PSB and MDF
(MDF-wrapped PSB) formats are supported.

**"String count mismatch"**
The JSON strings file passed to `pack` has a different number of entries than
the original file. The binary format has a fixed string count — you must provide
exactly the same number of strings, one per slot.

**"Failed to parse JSON response"**
The LLM returned output that isn't valid JSON. This happens with smaller or
lower-quality models. Try a larger model (e.g. qwen2.5:32b instead of 14b), or
reduce `batchSize` so the prompt is simpler.

**"Connection refused localhost:11434"**
Ollama (or your LLM server) is not running. Start it with `ollama serve` and
verify `ollama list` shows your model.

**"model not found"**
The model name in `llm.model` doesn't match an installed model. Run `ollama list`
to see available models and `ollama pull <model>` to download one.

**Translations are wrong or nonsensical**
Reduce `temperature` (0.1–0.3) for more deterministic output. Make sure your
model supports Japanese well (qwen2.5, gemma, llama 3+). Add a glossary for
character names to prevent inconsistent romanization.

## Architecture

```
.scn file
  │
  ▼
PSB/MDF parser          ── extract binary header + string table
  │
  ▼
Bytecode analyzer       ── reorder strings to narrative (logical) order
  │
  ▼
Markup protector        ── replace [tags], {tags}, <tags> with PUA tokens
  │
  ▼
Cache lookup            ── SQLite cache (SHA-256 keyed by speaker+text)
  │
  ▼
Prompt builder          ── merge system prompt, glossary, strings into LLM request
  │
  ▼
LLM client              ── fetch /v1/chat/completions with retry + backoff
  │
  ▼
Response validator      ── unwrap JSON, verify IDs, count placeholders
  │
  ▼
Markup restore          ── PUA tokens back to original markup
  │
  ▼
Apply logical order     ── reverse the reorder mapping
  │
  ▼
PSB/MDF serializer      ── splice new string data, rewrite header, MDF wrap
  │
  ▼
Atomic write            ── tmp file + rename for crash safety
```

## License

MIT
