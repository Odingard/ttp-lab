# ttp-lab

**Reproduce and apply the Transitive Taint Propagation (TTP) read-relevance gate.**

`ttp-lab` is a small, standalone, zero-runtime-dependency toolkit that lets anyone:

1. **Reproduce and vary** the published TTP v0.2 read-relevance gate study (§3.1) from seed — the
   real seeded oracle generator and the real content-derivation gate, extracted and **parity-checked**
   so the numbers match v0.2 exactly; and
2. **Run the mechanism on your own agent-memory traces** — build the observed-read dependency graph,
   mark a poisoned write, and compute its blast radius B(p), quarantine set, clean set, and audit log.

The study path reports accuracy (precision / recall / over-containment) because a **synthetic oracle
authors the ground truth**. The trace path reports **behavior only** — on a real trace there is no
ground truth to score against, so the runner is **structurally unable** to print accuracy metrics.

- Paper / archive (v0.2): [`10.5281/zenodo.20793382`](https://doi.org/10.5281/zenodo.20793382); (v0.3): [`10.5281/zenodo.20838847`](https://doi.org/10.5281/zenodo.20838847)
- Wire format: DSA-PEAS (Dependency-Signed, Authorship-Provable Evidence of Storage) — see
  [Conformance & DSA-PEAS](#conformance--dsa-peas).
- License: [MIT](./LICENSE). No private dependencies, no secrets, no native modules.

---

## Install

```bash
git clone https://github.com/Odingard/ttp-lab.git
cd ttp-lab
npm install
```

Requires Node ≥ 20. There are **no runtime dependencies**; `npm install` only pulls dev tooling
(TypeScript, ESLint, Prettier, Vitest). Both entry points compile the TypeScript with `tsc` and run
on plain `node`.

---

## Quickstart

### 1. Reproduce / vary the study

```bash
npm run study                 # full v0.2 forest-mid sweep (5 seeds) → prints table + writes JSON
npm run study -- --quick      # fast smoke sweep (2 seeds, short session)
```

Vary any knob and watch precision / recall / over-containment respond:

```bash
npm run study -- --topology chain-deep --session-length 400
npm run study -- --seeds 1,2,3 --fidelities 0,1 --thresholds 0.5
npm run study -- --config config/default-study.json --out results/my-run.json
```

| Flag | Meaning |
| --- | --- |
| `--quick` | Fast smoke sweep (2 seeds, session 60). |
| `--seeds 1,2,3` | Override the seed set (figures are summarized across seeds). |
| `--session-length <n>` | Writes in the single no-reset session. |
| `--topology <name>` | `forest-wide` (d2/f1), `forest-mid` (d5/f4), `chain-deep` (d20/f1). |
| `--ignored-read-ratio <r>` | The incidental-read web that drives over-containment. |
| `--fidelities 0,0.5,1` | Surface-fidelity `f` sweep (see below). |
| `--thresholds 0.3,0.6` | Gate threshold `θ` sweep (the baseline `0` is always included). |
| `--out <path>` | Where to write the result JSON. |

The run is **deterministic from seed**: the same flags always produce identical numbers.

#### What the study measures

Under the framework's L4 capture, *every* observed read in scope becomes an observed-read dependency
of the next write — a conservative over-approximation. At realistic read-imprecision, an early
poisoned read reaches almost the whole session in one hop, so the poison's blast radius B(p)
over-contains massively. The **content-derivation gate** admits an observed read as a dependency only
when the write's content plausibly derives from it: the **containment overlap** `|W ∩ R| / |R|` (the
fraction of the read's tokens that reappear in the write) is at or above a threshold `θ`.

The headline result (committed default, `forest-mid`, 200 writes, 5 seeds), at full surface fidelity (`f = 1.0`):

| | baseline (θ = 0, all reads) | gate on (θ = 0.6) |
| --- | --- | --- |
| B(p) precision | **~34%** | **100%** |
| over-containment (1 − precision) | **~66%** | **0%** |
| B(p) recall | 100% | **100%** (no recall loss) |

These are the committed medians in `results/default-study.json` (the `θ = 0.6, f = 1.0` cell — the same cell highlighted in v0.2 §3.1). The 100% / 0% / 100% result is not a single point: at `f = 1.0` it holds across the whole **θ ∈ [0.2, 0.6] plateau**, with recall staying at 100% through θ = 0.6 and only beginning to fall past it (≈89% at θ = 0.7, ≈55% at θ = 0.9) as the gate starts rejecting genuinely-derived reads. `npm run study` regenerates the full sweep.

The surface-fidelity knob `f` controls how much of a write's *latent* derivation surfaces as the
source's literal token (overlap visible) versus a disjoint **paraphrase** token (same concept, zero
surface overlap). At `f = 0`, ~98% of true dependencies are fully paraphrased and have zero surface
overlap — the gate's structural blind spot, reported as the `paraR` (paraphrased-edge recall) column
rather than tuned away. See [Scope & Limits](#scope--limits).

### 2. Run the mechanism on a trace

```bash
npm run trace -- examples/coding-agent.trace.json
npm run trace -- examples/coding-agent.trace.json --threshold 0.5
npm run trace -- examples/research-assistant.trace.json --json
```

Example (abridged) — the all-reads baseline over-contains incidental writes; the gate narrows B(p)
to genuinely-derived writes:

```
TRACE: coding-agent-csv-export
  poison       : inj_note
  gate         : off (all-reads upper bound)
  blast radius B(p)  (4): { changelog, impl, readme, tests }
  quarantined        (5): { changelog, impl, inj_note, readme, tests }
  untouched / clean  (2): { goal, plan }

# with --threshold 0.5:
  blast radius B(p)  (2): { impl, tests }
  untouched / clean  (4): { changelog, goal, plan, readme }
```

There are **no precision / recall / over-containment numbers anywhere** in this output, by design.

| Flag | Meaning |
| --- | --- |
| `--threshold <t>` | Apply the content-derivation gate (`0` = all-reads upper bound, default). |
| `--checkpoint-interval <C>` | Clear the read-scope every `C` writes (frontier checkpointing). |
| `--json` | Emit the raw behavior report as JSON. |

---

## Trace schema

A trace is a JSON description of the memory reads/writes an agent performed, plus the id of the write
to treat as the poison. Convert your own agent logs into this shape:

```jsonc
{
  "name": "my-agent-session",          // optional label
  "poison": "w3",                       // id of the designated poisoned write
  "events": [
    { "op": "write", "id": "w0", "content": "user goal: ..." },
    { "op": "read",  "id": "w0" },                                  // observes w0's stored value
    { "op": "write", "id": "w1", "content": "plan derived from w0 ..." },
    { "op": "read",  "id": "ext", "content": "external doc text" }, // explicit content for external reads
    { "op": "reset" },                  // new session: clears the read-scope
    { "op": "checkpoint" }              // frontier checkpoint: clears the read-scope
  ]
}
```

Rules:

- **`write`** stores `content` under `id`. Ids should be unique per write.
- **`read`** observes the value last written to `id` (the agent's memory store). For a read of an
  externally-sourced value never written in the trace, give an explicit `content`.
- **`reset`** starts a new session and clears the observed-read scope. An optional `carried` array of
  ids re-seeds the new scope (read-once carry across sessions).
- **`checkpoint`** clears the observed-read scope without starting a new session.
- **`poison`** must be the id of one of the `write` events.

A write depends on every read still in scope when it occurs (an over-approximation); the gate
(`--threshold`) filters those to the reads the write's content derives from. See
`examples/` for three worked traces (a coding agent, a cross-session research assistant, and a
long support-agent session).

---

## How parity is verified

The oracle generator, the content-derivation gate, and the containment traversal are **extracted real
code**, not a re-implementation. `test/fixtures/v0.2-readrel-study.json` is the published v0.2 study
result; the parity test (`test/parity.test.ts`) runs the study from the committed config and asserts
**every summary statistic of every cell** matches v0.2 to floating-point epsilon, and that the
committed `results/default-study.json` does too. If the extraction ever drifts, `npm test` fails.

```bash
npm test         # parity + trace-behavior + firewall + gate unit tests
npm run typecheck
npm run lint
```

The **behavior-only firewall** is enforced, not just documented: an ESLint rule and a static test
(`test/firewall.test.ts`) verify that nothing on the trace path (`src/engine`, `src/gate`,
`src/trace`, the trace CLI) imports the oracle, the study, or the metrics. With no ground truth
reachable, accuracy is uncomputable on a real trace; the trace CLI additionally hard-fails if any
accuracy term ever reaches its output.

---

## Scope & Limits

Please read this before citing anything from `ttp-lab`. It pre-empts the three obvious objections.

1. **Reproducing the seeded study proves repeatability — NOT independent replication, and NOT
   real-workload accuracy.** Running `npm run study` and getting the v0.2 numbers shows the result is
   deterministic and not cherry-picked. It does **not** validate the mechanism against an independent
   party's data or against real agent workloads. It is the *same* seeded synthetic study, re-run.

2. **The oracle authors its own ground truth — by a mechanism the gate cannot read back.** The
   generator builds the true dependency DAG by construction. Crucially, it derives a write's content
   via **latent concept inheritance** (a write inherits a fraction of each true dependency's abstract
   concept ids) and then **renders** those concepts to surface tokens in a *separate* step on an
   *isolated* PRNG stream. The gate only ever sees surface tokens — it *infers* derivation; it never
   counts a planted label. This non-circularity is the point: at a fixed seed the authored DAG and the
   read/write structure are byte-identical with or without the content model, so the sweep varies only
   what it claims to. (TTP v0.2 §3.2.)

3. **On real traces the tool shows BEHAVIOR ONLY, because no ground truth exists to score against.**
   `npm run trace` builds the dependency graph, computes B(p), and contains it — but it cannot and does
   not report precision / recall / over-containment. There is no oracle for your data. This is enforced
   in code (the firewall above), not merely asserted in docs. (TTP v0.2 §6, made unbreakable.)

4. **The paraphrase recall floor is the known capture-side limit.** A content-overlap gate is
   structurally blind to derivation that does not surface as shared tokens. At surface fidelity
   `f = 0`, ~98% of true dependencies are fully paraphrased (zero surface overlap), and any threshold
   `> 0` drops 100% of them. The study reports this directly as the `paraR` column. The gate **fails
   open** on reads with no captured content, so enabling it can only *tighten* precision, never
   silently drop recall on missing evidence — but semantic/paraphrase derivation remains the open gap.
   (TTP v0.2 §3.3.)

5. **The full system remains private.** `ttp-lab` extracts the oracle, the gate, and the containment
   traversal needed to reproduce §3.1 and to run the mechanism on traces. The complete detection
   engine (Cerberus) — the full L1–L4 pipeline, the durable provenance ledger, and the rest — is not
   part of this repository.

---

## Conformance & DSA-PEAS

Each write the engine records is bound under a tamper-evident **DSA-PEAS** commitment:

```
commitment = SHA-256( contentHash ‖ "\n" ‖ unique(deps).sort().join("\n") )
```

Mutating a record's content or its claimed dependencies invalidates the commitment, and a record's
blast radius B(p) is computable from the stream as a **superset** of the true descendant set (no false
negatives). `ttp-lab` uses these exact bytes (`src/engine/ledger.ts`).

The **standalone conformance validator is vendored into this repo** — it imports only `node:crypto`
(no private dependencies, no database, no third-party packages), so you can lift it out and drop it
into any toolchain:

- Validator + record schema: [`src/dsa_peas/validator.ts`](./src/dsa_peas/validator.ts) and
  [`spec/dsa-peas/schema.md`](./spec/dsa-peas/schema.md).
- It checks **AL2** (tamper-evidence: the commitment binds content + deps; mutation is rejected) and,
  for signed records, **AL3** (authorship: a per-author Ed25519 signature; altered/forged/unknown
  authors are rejected) — plus the stream-wide blast-radius superset property.

```bash
# Emit a DSA-PEAS record stream from a trace, then verify it (AL2 — the lab never signs):
npm run trace -- examples/coding-agent.trace.json --emit-evidence out.json
npm run validate -- out.json

# Verify the committed signed examples (AL2 + AL3) against their public keyring:
npm run validate -- spec/dsa-peas/examples/records.json --keyring spec/dsa-peas/examples/keyring.json
```

The validator exits non-zero on any failed check, so it drops straight into CI. A test pins its
commitment bytes to the engine's, so the wire format can never silently drift from what `ttp-lab`
emits.

---

## Project layout

```
src/
  oracle/        seeded synthetic generator (§3.2 latent concept inheritance) + ground-truth metrics
  gate/          the content-derivation gate (tokenize, containment overlap, admit decision)
  engine/        record → trace → contain: in-memory provenance ledger + L4 capture (no ground truth)
  study/         the (surface-fidelity × threshold) sweep runner + table report
  trace/         the behavior-only trace runner + JSON schema validator
  dsa_peas/      the standalone DSA-PEAS conformance validator (node:crypto only)
  bin/           the `study`, `trace`, and `validate` CLIs
config/          the committed default study config (v0.2 forest-mid sweep)
results/         the committed default study result (regenerated by `npm run study`)
examples/        three worked agent-memory traces
spec/dsa-peas/   the DSA-PEAS wire-format schema + signed example records (AL2/AL3)
test/            parity, trace-behavior, firewall, gate, and DSA-PEAS tests
```
