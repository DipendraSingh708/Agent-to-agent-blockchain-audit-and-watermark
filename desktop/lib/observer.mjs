import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generatePartyKeyPair, keccakHash, signJcsPayload, verifyJcsSignature } from './jcs-keccak.mjs';
import { verifyCrossSignedAcceptance, verifySignedOutcomeV2 } from './completeness-checker.mjs';
import { planFor } from './workflow.mjs';

function instant(value) {
  const ms = Date.parse(value);
  assert.ok(Number.isFinite(ms) && new Date(ms).toISOString() === value, 'Invalid timestamp');
  return ms;
}

function read(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function writeOnce(path, data) {
  writeFileSync(path, JSON.stringify(data) + '\n', { flag: 'wx', flush: true });
}

// The trusted service runs in the supervisor, outside all three agents. Its
// public key is pinned in the original inventory. Reopening that inventory
// produces a read-only verifier with no signing capability.
export function createObserver(output, header, { clock = Date.now } = {}) {
  const registry = new Map(header.keys);
  const plan = planFor(header.session, registry, header.deadlineAt, header.order);
  const deadline = instant(header.deadlineAt);
  const dir = join(output, 'receiver-store');
  const key = header.observerPublicKey ? null : generatePartyKeyPair('receipt-service');
  if (key) header.observerPublicKey = key.publicKeyPem;
  const publicKey = header.observerPublicKey;
  const time = () => new Date(clock()).toISOString();

  function locate(index, acceptance) {
    assert.ok(verifyCrossSignedAcceptance(acceptance, registry).valid, 'Invalid acceptance');
    const { acceptedAt, challenge, ...terms } = acceptance.payload;
    assert.deepEqual(terms, plan[index].terms);
    assert.ok(instant(acceptedAt) < deadline && typeof challenge === 'string' && challenge.length === 36);
    // The acceptance commitment includes both the session and fresh challenge.
    const attemptId = acceptance.acceptanceHash;
    const base = join(dir, terms.requesterId + '-' + attemptId);
    return { attemptId, quote: base + '.json', proof: base + '.proof.json' };
  }

  function checkQuote({ outcome, result }, acceptance) {
    const a = acceptance.payload;
    assert.ok(verifySignedOutcomeV2(outcome, registry).valid, 'Invalid provider signature');
    const { occurredAt } = outcome.payload;
    assert.ok(instant(occurredAt) >= instant(a.acceptedAt), 'Result predates acceptance');
    assert.deepEqual(outcome.payload, {
      receiptType: 'TASK_OUTCOME_V2', acceptanceHash: acceptance.acceptanceHash,
      taskId: a.taskId, parentTaskId: a.parentTaskId, caseOrChainId: a.caseOrChainId,
      recordedBy: a.providerId, occurredAt, outcomeType: 'completed', resultHash: keccakHash(result),
    });
  }

  function evidence(files, acceptance) {
    const quote = read(files.quote);
    checkQuote(quote, acceptance);
    const { payload, signature } = read(files.proof);
    assert.ok(verifyJcsSignature(payload, signature, publicKey), 'Invalid service signature');
    assert.equal(payload.attemptId, files.attemptId);
    assert.equal(payload.quoteHash, keccakHash(quote));
    assert.ok(instant(quote.outcome.payload.occurredAt) <= instant(payload.storedAt) &&
      instant(payload.storedAt) <= instant(payload.observedAt), 'Invalid service chronology');
    return { quote, payload };
  }

  function store(sender, { index, evidence: { acceptance, outcome, result } }) {
    assert.ok(key, 'Observer opened in read-only mode');
    assert.equal(sender, plan[index].terms.requesterId, 'Only the receiver can submit a quote');
    const files = locate(index, acceptance);
    const quote = { outcome, result };
    checkQuote(quote, acceptance);
    mkdirSync(dir, { recursive: true });
    try {
      writeOnce(files.quote, quote);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const previous = evidence(files, acceptance);
      assert.equal(previous.quote.outcome.outcomeHash, outcome.outcomeHash, 'Conflicting retry');
      return;
    }
    // Storage completion is defined as return from the durable write. Only
    // attest after independently reading the exact result back from disk.
    const storedAt = time();
    const visible = read(files.quote);
    const observedAt = time();
    assert.deepEqual(visible, quote);
    assert.ok(instant(outcome.payload.occurredAt) <= instant(storedAt) &&
      instant(storedAt) <= instant(observedAt), 'Invalid service chronology');
    const payload = { attemptId: files.attemptId, quoteHash: keccakHash(visible), storedAt, observedAt };
    writeOnce(files.proof, { payload, signature: signJcsPayload(payload, key.privateKeyPem) });
  }

  function inspect(entries) {
    return plan.map(({ terms }, index) => {
      const row = { index, taskId: terms.taskId, receiver: terms.requesterId, deadlineAt: terms.deadlineAt,
        attemptId: null, storedAt: null, observedAt: null, resultHash: null };
      try {
        const matches = entries.filter(e => e.type === 'accept' && e.index === index);
        if (!matches.length) return { ...row, status: 'UNRESOLVED', reason: 'No accepted attempt' };
        assert.equal(matches.length, 1, 'Ambiguous attempt');
        const { acceptance } = matches[0];
        const files = locate(index, acceptance);
        row.attemptId = files.attemptId;
        const { quote, payload } = evidence(files, acceptance);
        // Missing reports never erase service state. Contradictory reports
        // cannot be used to confirm a different result for this acceptance.
        for (const e of entries.filter(e => e.index === index && ['outcome','acknowledge'].includes(e.type))) {
          const signer = e.type === 'outcome' ? terms.providerId : terms.requesterId;
          assert.ok(verifySignedOutcomeV2(e.receipt, registry).valid &&
            e.receipt.payload.recordedBy === signer && e.receipt.outcomeHash === quote.outcome.outcomeHash &&
            keccakHash(e.result) === quote.outcome.payload.resultHash, 'Conflicting journal evidence');
        }
        const { storedAt, observedAt } = payload;
        const timely = instant(storedAt) <= deadline;
        return { ...row, storedAt, observedAt, resultHash: quote.outcome.payload.resultHash,
          status: timely ? 'ON_TIME' : 'LATE', reason: timely ? 'Stored by deadline' : 'Stored after deadline' };
      } catch (error) {
        if (error.syscall) return { ...row, status: 'UNRESOLVED', reason: 'Storage record or proof unavailable' };
        return { ...row, status: 'INVALID', reason: 'Mismatched or malformed evidence' };
      }
    });
  }
  return { store, inspect };
}
