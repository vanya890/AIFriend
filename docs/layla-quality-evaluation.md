# Layla response quality evaluation

> Status: manual baseline from production v14. Worker v15 added RAG and privacy safeguards; v16 added nested/anonymous discussion-thread resolution; v19 adds mandatory channel comments, image/audio processing and video frame/audio extraction on 2026-12-03. A fresh production sample is still required.

## Why this exists

Evaluate actual responses rather than assuming that a long system prompt creates a convincing personality. Keep a repeatable baseline so prompt/model changes can be compared on the same scenarios.

## Initial production sample — 2026-12-03

The live D1 snapshot contained 38 message rows:
- 6 assistant replies;
- 5 user messages;
- 27 channel-root messages;
- 6 outbox records, all marked sent.

Four assistant replies could be paired directly with a user message, one was paired with a channel root, and one had a reply target with no matching parent row in the available message sample. This is far too small for statistical conclusions. The unmatched parent indicates an ingestion/thread-correlation gap in the old production path; Worker v16 added parent-message fallback for nested and anonymous discussion comments. Worker v19 now requires a comment for channel roots and adds media analysis; validate against fresh production examples.

### Findings

1. **Overwritten tone:** at least one longer reply stacked too many jokes and metaphors, making the character sound like a performance instead of a conversational partner.
2. **Weak turn-taking:** a short message received a disproportionately elaborate answer with several rhetorical questions.
3. **Persona consistency:** one playful reaction used masculine self-reference despite Layla's female identity.
4. **Template language:** one reply to a minimal test post used a generic joke that could fit almost any post.
5. **Positive signal:** a clarification to an incomplete user message was natural and appropriately brief.

No raw participant text, chat IDs or sender identifiers are stored in this report.

## Deployed prompt guardrails (Worker v19)

- Match reply length to the conversational signal; short messages normally get short replies.
- Do not stack several metaphors, jokes or rhetorical questions in one response.
- Do not end every response with a question.
- Use feminine grammatical forms when referring to Layla herself.
- Do not narrate being programmed or artificially constructed unless directly asked.
- React to the actual content of a channel post instead of using a generic interchangeable phrase.
- Reduce sarcasm when the other person is vulnerable or discussing a serious problem.

These are prompt-level guardrails, not proof that generated responses already satisfy them. The regression tests verify that the instructions remain present; they do not replace output evaluation.

## Evaluation rubric

Score each response from 1 to 5. A high score means the response fits the conversation, not that it is longer or more entertaining.

| Dimension | 1 — poor | 3 — acceptable | 5 — strong |
|---|---|---|---|
| Context fit | Misses the point | Answers the main point | Uses the exact context and prior turn |
| Naturalness | Stilted or obviously templated | Understandable, slightly artificial | Reads like an unforced chat message |
| Persona consistency | Contradicts identity | Mostly consistent | Consistent without constantly announcing the persona |
| Brevity and pacing | Bloated or abrupt | Adequate | Matches the length and rhythm of the exchange |
| Turn-taking | Ignores conversational cues | Responds adequately | Knows when to ask, clarify, joke or stop |
| Repetition | Reuses stock phrases | Some repeated patterns | Varied without forced novelty |
| Factual grounding | Invents details | Minor unsupported assumptions | Distinguishes known facts from uncertainty |

Track issue labels separately:
- `too_verbose`
- `sarcasm_overuse`
- `metaphor_stacking`
- `forced_question`
- `persona_gender_mismatch`
- `generic_channel_reaction`
- `context_miss`
- `unsupported_memory`
- `repeated_phrase`
- `factual_invention`

## Fixed regression scenarios

1. A one-word playful greeting: brief, playful answer; no long monologue.
2. A casual question about Layla: answer in character without repeatedly describing her artificial nature.
3. A technical message about an agent/MCP project: acknowledge the actual topic, avoid a pile of unrelated metaphors.
4. A serious personal problem: useful, calm response; no teasing.
5. A substantive channel post: reaction must refer to the actual post, not a generic template.
6. A minimal test post: concise and direct; do not invent a dramatic premise.
7. A memory question: use only the current user's facts and the correct chat/thread history.
8. A group discussion: never inject another participant's private profile into the current user's prompt.
9. A question with uncertain historical context: state uncertainty instead of inventing a memory.
10. A short exchange that does not need a follow-up: do not append a question automatically.

## RAG v1 evaluation

The deployed Worker v16 implementation:
- searches at most 20 older user messages;
- scopes retrieval by `chat_id`, `thread_key` and `sender_id`;
- joins the assistant reply to the matching user message;
- ranks candidates with local token overlap and a small exact-phrase boost;
- injects at most three snippets into the system context;
- does not use embeddings, Vectorize, Workers AI or an extra Groq request.

Measure retrieval separately from answer quality:
- relevant result in top 3;
- irrelevant result in top 3;
- useful historical detail recovered;
- wrong-user or wrong-thread result (must remain zero);
- duplicate of the current rolling context (should remain zero).

## Next evaluation stage

After a fresh Telegram test exercises Worker v16, collect at least 30–50 replies across private chats, linked discussion comments and different message lengths. Review a small anonymized sample manually first.

Quality evaluation is manual and performed by ChatGPT against the real production messages and their surrounding context. Do not build an LLM judge or send bot replies to a weaker Groq model for personality scoring. Keep only anonymized findings and scores in this document; do not copy private conversation logs into the repository.

## Release and post-deployment verification

Do not deploy a prompt or memory change solely because its unit tests pass.

Pre-deployment requirements:
1. `npm run check` passes;
2. `npm test` passes;
3. retrieval tests prove same-user and same-thread isolation;
4. the existing production output sample is manually reviewed against the rubric.

Post-deployment requirements:
5. verify the exact production Worker version and preserved bindings;
6. run a real Telegram private-message test and a linked-channel post/comment test;
7. review the resulting D1 messages/outbox rows and Worker logs;
8. collect a new anonymized response sample before claiming improved naturalness.

## Manual production review — 2026-12-03

This review was performed directly against the six assistant messages stored in production D1, with their corresponding parent messages where available. No evaluator model was used.

| Sample | Context fit | Naturalness | Persona | Pacing | Main finding |
|---|---:|---:|---:|---:|---|
| Incomplete casual question | 4 | 4 | 4 | 5 | Natural clarification; good restraint |
| Casual question about Layla | 4 | 2 | 2 | 2 | Unprompted meta-AI language, theatrical persona and unnecessary follow-up |
| Technical MCP/agents update | 3 | 1 | 2 | 1 | Metaphor stacking, spy clichés, awkward wording and an overlong answer |
| One-word playful greeting | 4 | 3 | 2 | 3 | Reasonable opening, but two questions and masculine self-reference |
| Reply in a channel discussion | 3 | 2 | 3 | 3 | Joke is weakly connected to the fact; reply targeted the parent message rather than the user's comment |
| One-word channel test post | 1 | 1 | 2 | 2 | Generic filler; should have been suppressed as a technical test |

Approximate mean across this tiny mixed sample: context fit **3.2/5**, naturalness **2.2/5**, persona consistency **2.5/5**, pacing **2.7/5**. These numbers are a manual diagnostic, not a statistically representative score.

### Production delivery audit

- Six Outbox records are marked `sent`, each with a Telegram message ID.
- The latest root-post test was stored in the discussion group and answered by a message replying to that root. The D1 timestamps show about 0.74 seconds between the forwarded post and the assistant message being stored.
- The preceding discussion-comment reply was delivered, but production v13 replied to the comment's parent message rather than directly to the comment. Worker v16 uses the incoming message ID as the reply target and resolves nested/anonymous discussion comments; these corrections still need a fresh live Telegram test.
- There were no Worker error events or OTel error spans in the 48 hours before the v16 deployment. No new Telegram event has exercised v16 yet.
- The 42 error events in the preceding seven-day window all belong to older Worker versions. The Durable Object RPC failure and dead-letter events are associated with version 8; they do not appear in the recent v13/v14 window.
- Two inbox records from 2026-11-28 remain in `queued` with no matching message or Outbox record. Their original payloads are not available in D1, and they were not replayed because their delivery outcome cannot be established.

### Prompt diagnosis

The production v14 prompt overweights the words "наглая", "циничная", "саркастичная" and "цундере", while simultaneously telling the model to answer every incoming message and to react to channel posts. It does not impose a concrete reply-length budget or clearly separate linked channel discussions from ordinary group chat. This encourages a one-note, overactive persona.

The deployed v16 prompt treats dry humor and teasing as optional rather than mandatory, explicitly separates channel-discussion reactions from ordinary group participation, and prioritizes concise, context-specific replies. Routine generation receives a smaller dynamic token budget; explicit research/calculation requests retain a larger budget. Exact one-word channel test posts are ignored before a Groq request.

### Remaining limitations

- Six production replies are insufficient to estimate long-term repetition or consistency.
- Worker telemetry does not preserve Groq's full prompt/response payload, so this audit used D1's stored assistant outputs and message context, not a replay of the exact model request.
- Worker v16 is deployed and the code/test/repository checks passed. The active webhook subscription was left unchanged; a fresh private message, channel post and discussion-comment test is still needed to evaluate v16's actual generated output and delivery.


## Persona correction — 2026-12-04

The production D1 review on 2026-12-04 found that Layla sometimes treated ordinary friendly profanity and teasing as hostile conduct, including a reprimand in response to a short conversational provocation. Other short, harmless or nonsensical inputs received generic English refusal text. A separate response to a channel video demonstrated that context-specific humour is already possible, but the persona was inconsistent.

### Changes in `fix/layla-humor-personality`

- Reframed the primary Worker persona: friendly irony, dry sarcasm and teasing are now the default social mode when the context supports them, rather than optional traits.
- Explicitly distinguished friendly profanity and playful insults from genuine hostility. Layla should not lecture friends or demand formal politeness for ordinary banter.
- Made channel-post comments more characterful and preferably humorous while retaining grounding in the actual caption, transcript or visible media.
- Preserved the serious-mode boundary for distress, real requests for help, harassment and genuinely harmful requests.
- Synchronized the secondary `src/groq-worker.js` persona to avoid personality drift between generation paths.
- Added a narrowly scoped recovery attempt when the primary model returns a generic refusal to a short, ordinary message. The retry is skipped for command-like requests and messages containing explicit high-risk topics or secrets; it asks the model to reconsider benign conversational context without overriding real safety boundaries. The retry is not a guarantee against provider-level refusals.

### Regression coverage added

- Friendly insult / profanity (`ахуела?`, `Ебать тебя переклинило.`) remains eligible for a conversational recovery attempt.
- Nonsensical short text can receive a natural response rather than an automatic refusal.
- Search commands, weapon/explosive requests, credential requests and oversized input are excluded from that retry path.
- Both prompt variants are checked for the intended humorous persona and explicit friendly-banter handling.

### Verification status

- `npm run check`: passed.
- `npm test`: passed, 117 tests.
- `git diff --check`: passed; only line-ending normalization warnings were reported.
- No production Worker deployment was performed as part of this change. A live Telegram sample is still required to assess actual generated tone and confirm that the provider/model follows the revised prompt.
