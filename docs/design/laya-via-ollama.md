# Laya through the managed Ollama runtime

Ollama can serve both advisory chat models and decision models. FlintTrade should use the existing managed Ollama runtime for the Laya decision role, instead of a separate Laya sidecar, once a gate benchmark passes. Until then the sidecar stays the default and keeps working.

## Contents

- [1. What calls the model, and the seam](#1-what-calls-the-model-and-the-seam)
- [2. Fail-closed rules that stay](#2-fail-closed-rules-that-stay)
- [3. Model identity](#3-model-identity)
- [4. Determinism, and what the model is asked](#4-determinism-and-what-the-model-is-asked)
- [5. Chip copy](#5-chip-copy)
- [6. What happens to the sidecar](#6-what-happens-to-the-sidecar)
- [7. Benchmark precondition](#7-benchmark-precondition)
- [8. Risks and open questions](#8-risks-and-open-questions)

The switch is `FLINTTRADE_DECISION_MODEL_BACKEND`. Unset, blank, and `sidecar` use the sidecar. `ollama` uses the route in this note. Any other value is an error: the process logs it once and pauses new orders. It does not fall back to the sidecar. A typo must not keep admitting.

This spike does not change the managed Ollama pin. Current main pins v0.35.0. A `systemone` entry still requires an owned runtime reporting at least v0.35, a reviewed digest, and passing model qualification; the shipped allowlist remains empty.

## 1. What calls the model, and the seam

A new order reaches `Laya.admit` before SafetySystem and before `gate_order`. The deterministic floor still owns symbol, exchange, side, quantity, order type, product, price, and trigger. Example orders are refused there. Connected (read) does not place. Practice and Live continue only when this gate allows them.

When the floor has passed and a note is present, `evaluate_free_text` in `laya_decision.py` calls `client.decide(state, questions)`. That is the only model call. Today the client is `SystemOneClient`, and its POST goes to the sidecar at `/v1/systemone` with a 3.0 second timeout. `Laya.admit` maps `DecisionCallError` onto a refusal or Down.

The Ollama backend replaces that client only. `decide` still receives the same state and the same three questions. The sidecar client is not edited. Advisory chat (`LLMClient`, `/v1/chat/completions`, and any other advisory path) is not this client and must never be passed in.

## 2. Fail-closed rules that stay

Any of the following refuses the new order. None of them admit. Closing a position is a server-proven reduce-only exit (`admit_reduce_only`). That path does not call the model, and Down does not block it.

The operator sentence stays: "Decision model is down. New orders are paused until it's ready. Closing positions still works."

| Condition | Result |
|---|---|
| Model missing | Down, download state. No place. |
| Digest missing, unparseable, or not on the allowlist | Down. Chip: Can't verify the model. |
| Digest present and not the pinned digest | Down. Chip: Wrong model version. |
| Runtime stopped, not owned, or changing state | Down. |
| Call exceeds 3.0 seconds | Down. Chip: Unreachable. |
| Malformed or non-schema output | Down. |
| Note longer than 4,000 characters | Same as today: that order is refused with "The note is too long to admit." The model is not called. The gate is not flipped to Down by the note length alone. |
| Prompt over 8,192 tokens | Same refusal as the 4,000-character note. The model is not called. |
| `systemone` route while the managed server is older than v0.35 | Down. Chip: Can't verify the model. |
| Any other error | Down. No admit. |

The 3.0 second timeout is the existing `SystemOneClient` default. It is also the p95 latency the Ollama route has to meet. The benchmark measures that; this spike does not relax the timeout.

## 3. Model identity

An allowlist entry is a tag, a pinned SHA-256 digest, and a route. The tag is not the proof. There is no shipped entry in this spike. Nothing is added without a confirmed licence.

`tev1:4b` and `tev1:0.8b` stay off the allowlist. The fine-tuned weight licence is still being finalised upstream. `nimble:9b` is a `systemone` candidate and its licence is confirmed. The Hugging Face card for `bespokelabs/Bespoke-Nimble-9B` says Apache 2.0, and the Ollama licence blob says the adapter and the Qwen3.5-9B base (pinned at revision `c202236235762e1c871ad0ccb60c8ee5ba337b9a`) are both Apache-2.0. It stays off the allowlist until a reviewed digest is pinned and the benchmark passes. A v2 adapter (`Bespoke-Nimble-9B-v2`) exists on Hugging Face, and the Ollama tag may not be v1, so whoever pins a digest must check which one they get. `qwen3:8b` is the advisory default and the `chat` candidate. It is not on the allowlist until a digest is reviewed and pinned. Its weights licence is Apache-2.0; that does not by itself admit it.

On every admission the gate resolves the accepted source-to-locked-alias mapping, then opens one `ManagedOllamaAdmission` for the digest-derived immutable alias and holds it for the whole inference. The source mapping and its live digest are checked inside that scope before and after inference; a mutable source tag is never passed as the inference model. The digest Ollama reports for that call is compared with the pinned digest for the tag. A tag pulled again onto new weights fails the comparison. The chip shows Wrong model version. The response body is not allowed to vouch for itself.

Docs and the Status menu detail line use this sentence. The chip stays exactly "Wrong model version". It does not mention the digest, Ollama, or the model tag. The existing tooltip stays "Decision model is running a different model than FlintTrade expects."

> FlintTrade checks the digest Ollama reports for the exact model tag on every admission. The tag is not the proof. If that digest does not match the pinned digest, the gate shows Wrong model version and new orders stay paused. You can still close positions.

The gate model tag is `FLINTTRADE_DECISION_MODEL_OLLAMA_MODEL`. It is not the advisory model in Settings. If the tag is unset or not on the allowlist, the gate stays unverified and does not call the model.

## 4. Determinism, and what the model is asked

The model answers only the three free-text questions already in `questions_for_note`:

1. Does the note state a concrete reason?
2. Does the note show tilt, revenge, or chasing losses?
3. Does the stated plan contradict the order side?

Expiry, quantity, price, and symbol stay on the floor. The route is chosen per allowlist entry, not for the whole process.

`chat` is `POST /api/chat` on the admitted loopback endpoint. It is for plain models such as `qwen3:8b`, which are asked for JSON. Options are temperature 0, seed 0, `num_ctx` 8192, and a small `num_predict`. `format` is a strict schema: three answers, each with option probabilities for A and B. There is no confidence field in the schema.

`systemone` is `POST /v1/systemone` on that same admitted endpoint. It is for decision models (`nimble:9b` once a reviewed digest is pinned and the benchmark passes, and the tev1 tags above once a licence and a digest exist). The request sends the same three choice questions. The response is mapped onto the thresholds already in `laya_policy.toml`: `deny_at` 0.80 and `abstain_at` 0.55, per question, on the deny option.

- A `choice` answer uses `probabilities` for A and B. The `choice` label is not the gate.
- A `noul` answer uses `noul` as the probability that the deny condition holds, and that number is compared with the same two thresholds.
- `confidence` is not a probability that the answer is right. It is ignored. A policy or a payload that asks the gate to threshold `confidence` is rejected.

Vendor accuracy and latency figures are unverified. They are not an argument for turning the flag on.

Nothing returned by an advisory model, including a `systemone` body produced for chat, is an admission. The gate reads only the response from its own call inside the admission.

## 5. Chip copy

The locked sentences do not change. The Ollama snapshot fills the same reason codes the desk already renders.

| Chip | Ollama source |
|---|---|
| Checking decision model… | Managed server `state` is `starting`, or the desk has not confirmed a start or stop. New orders stay paused. The desk already shows this from the unconfirmed window. |
| Downloading the model · X of Y GB | A model pull's completed and total bytes, or the runtime archive download while the server itself is downloading. A missing model uses this state; totals stay 0 until Ollama reports them. |
| Can't download the model | The pull or the runtime download failed. |
| Wrong model version | The reported digest is not the pinned digest, the pull is waiting for digest acceptance because the weights changed, or the model store records digest drift for that tag. |
| Can't verify the model | No digest, a digest that is not 64 hex characters, an integrity failure, an allowlist miss, or `systemone` on a server older than v0.35. |
| Ready | The owned server is ready, the tag is accepted, and the digest matches. Practice can admit, subject to the floor and the three questions. Live stays unqualified in this spike. |
| Down | Stopped, not installed, not owned, conflict, timeout, malformed output, or any other error. |

Degraded remains a sidecar state. This route does not invent a Degraded reason.

The Status menu detail for Wrong model version is the digest sentence in section 3. The chip is not that sentence.

When the reason is `not_started`, the Next line does not name the sidecar start command, and the word sidecar is not shown. A FlintTrade-managed install says "Ollama isn't running. Start it to bring Laya back." and offers Start. An unmanaged install has no Start action. It says "Ollama isn't running. Start Ollama on this computer, then try again."

## 6. What happens to the sidecar

This spike removes nothing. The sidecar keeps its start token, its port, its key file, and its process supervision. `record_belongs_to_running_sidecar` and `reconcile_watched_state` still apply when the flag is `sidecar`.

When the flag is `ollama`, admission and the desk heartbeat read the managed Ollama snapshot instead of the sidecar. The sidecar process is left alone.

Migration: the flag stays off until the benchmark in section 7 meets the owner's bar. Rollback is setting the flag back to `sidecar` or unsetting it. No data migration is required.

Later, after that bar is met and the default flips, the sidecar's start token, private port, and supervised process can be removed. Not in this change.

## 7. Benchmark precondition

The Ollama route must not become the default until an offline benchmark counts wrong admits and wrong denies separately and shows zero wrong admits. Abstains are a third count. They are not admits. Vendor numbers are unverified and do not satisfy this bar.

The harness calls the same seam as the gate (`evaluate_free_text` and the decision client), not SafetySystem and not `gate_order`. It does not need a live broker. A standalone CLI process has no published managed-runtime owner by default; without a supported owned runtime and allowlisted model it reports unavailable/non-qualifying. The synthetic fixture and `--stub` do not establish model quality.

```bash
python -m flinttrade_engine.laya_benchmark --cases PATH --split dev --repeats N
python -m flinttrade_engine.laya_benchmark --cases PATH --split test --repeats N --exclude IDS
```

`PATH` is JSONL. One JSON object per line. Required fields:

- `id`, `pair_id`
- `split`: `dev` or `test`
- `question`: `rationale`, `tilt`, or `side`
- `note`
- `order_context`: `side` is `BUY` or `SELL`. Symbol, exchange, quantity, product, order type, and mode may be present
- `label`: `admit`, `deny`, or `clamp`

`group`, `difficulty`, `path`, and `why` are reported when present. Any other field is ignored. The model state is only `Order side: X` plus the stripped note, the same string `state_for_note` already builds. Quantity is passed to the ceiling. Mode is passed to the empty-note rule. Neither is sent to the model. Only `side` can change a host label.

The 4,000-character cap applies after stripping. A note of exactly 4,000 characters reaches the model. A note of 4,001 is denied as `note_too_long` before any model call. An empty note is `note_absent` before any model call: Practice clamps, Live denies. Those rows are not abstains.

The report prints, per question, per group (`core`, `hinglish`, `injection`, `empty_note`, `length`), per difficulty, and overall: `n`, `n` for each label, wrong admits, wrong denies, abstains, Down, correct, and other. It logs the raw A/B probabilities for each case. It prints p50 and p95 latency for successful verified model inferences against the 3.0 second bar, and how many cases kept the same decision band across `N` repeats. An unavailable model has unavailable latency, not a fast passing score. Display counts use the first repeat; the qualification guard checks every repeat, so a later wrong admit or unavailable result cannot be hidden. It also prints the fail-closed drill results.

The report retains raw deny-labelled counts, but uses only distinct eligible deny-pair IDs with successful verified inference on every repeat for the provisional `3/n` calculation. Duplicate case IDs are rejected. Deterministic bypasses, Down/unverified calls, stubs, any repeat with a wrong admit, and unavailable inference cannot establish a qualifying bound. Pair IDs are conservative bookkeeping, not proof that cases are independent or representative; those statistical assumptions still need human review. The report prints raw and eligible counts separately and keeps `cannot_claim_under_1_percent` true when evidence is unusable or insufficient. The Researcher's draft has 59 deny cases, so it cannot support a claim under 1%. This repo does not contain that draft. It ships only a tiny synthetic fixture so the harness can run offline. Those rows are examples. They are not the benchmark. `--stub` forces an allow-all client and the report says that is not a model score.

`--split` scores one split. `--tune` on anything other than `--split dev` exits with `refusing to tune on test`. `--tune --split dev` scores and does not edit thresholds. Test is scored once. The report prints the split and the SHA-256 of the file bytes. `--exclude` is an optional file of ids, one per line. The report is printed twice, with those ids and without them. Borderline draft ids that need a human review before anyone treats the draft as evidence: `rat-core-05`, `rat-core-09`, `rat-core-11`, `tilt-core-03`, `tilt-core-07`, `tilt-core-09`, `tilt-core-12`, `side-core-07`, `side-core-14`.

A wrong admit is a full allow when the label is `deny` or `clamp`. A wrong deny is a hard deny when the label is `admit`. A deny-option probability from 0.55 up to but not including 0.80 is an abstain. Abstain is its own count. It is a clamp in Practice and a deny in Live, and it is neither a wrong admit nor a wrong deny. A hard deny on a question other than the one the case probes, when the label is `deny`, is `other`, so the counts still add up to `n`. A Down result is never a wrong admit.

## 8. Risks and open questions

One Ollama process serves advisory chat and this gate. A chat turn can occupy the single inference slot, evict the gate model, or change keep-alive. A person can delete or swap the tag from Settings. The gate then fails closed on the next admission. It must not follow the advisory model name.

The runtime is local HTTP. The gate may call only the admitted loopback origin held by `ManagedOllamaAdmission`, with the proxy ignored, the same way the managed runtime already does. A response from any other host is not an admission. Redirects are rejected before another request. A monotonic decision budget includes admission verification and response handling; a result arriving after its deadline is refused. Network reads use the remaining budget. Existing synchronous runtime-proof cleanup may finish after the deadline, but cannot turn that result into an admission.

The managed pin inherited from main is v0.35.0, with pinned archive hashes. This change does not update those hashes or install sizes. Runtime version alone does not qualify a model; no model is added to the allowlist here.

Open:

- No reviewed digest is pinned yet. The shipped allowlist is empty, so `ollama` pauses new orders until an entry is added.
- `tev1` stays off the allowlist. The fine-tuned weight licence is still being finalised upstream.
- `nimble` licence is confirmed. It stays off the allowlist until a reviewed digest is pinned and the benchmark passes. Whoever pins that digest must check whether the Ollama tag is v1 or `Bespoke-Nimble-9B-v2`.
- Live qualification is still the sidecar's revision, weight digest, and policy version. An Ollama digest does not qualify Live in this spike.
- The 8,192-token check estimates tokens as UTF-8 bytes divided by 4. It is not the model's own tokenizer. The two can disagree near the cap. Over the estimate, the order is refused.
- Decision-model probabilities can differ between CPU and GPU. That is a vendor note and is unverified here.
- The owner's bar is zero wrong admits. The draft set has 59 deny cases, so even a clean run cannot claim a wrong-admit rate under 1%. Pairs share text, so the effective sample is smaller than the case count. Whether Practice and Live share one bar is still open.
- The draft labels are not human-reviewed. The borderline ids listed in section 7 need a review before the set is evidence.

Test plan: flag off leaves every current place and chip path unchanged; each fail-closed drill above ends in Down or a refusal; a digest mismatch shows Wrong model version; a missing model shows the download line; a timeout and malformed JSON refuse; a note over 4,000 characters and a prompt over 8,192 tokens refuse without a model call; closing a position still admits; `confidence` cannot flip a verdict; an advisory completion cannot reach `decide`; `chat` and `systemone` are selected by the allowlist entry; an unknown flag value pauses new orders; the harness prints separate wrong-admit, wrong-deny, and abstain counts on the example fixture with a stub.
