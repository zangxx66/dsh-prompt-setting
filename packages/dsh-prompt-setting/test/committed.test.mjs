/**
 * The 0.2.3 committed-system-prompt fold (`core/committed.js`).
 *
 * 0.2.3 changed `system/message` into per-source deltas. This file pins the fold
 * rules the snapshot's `committed` view and the assembly watch's delivery verdict
 * both depend on: first admission, change, unchanged, retirement and rebuild —
 * plus the legacy (no `source.sections`) whole-prompt message, which the service
 * itself reads as "drop the committed set and rebuild".
 *
 * Run: `node --test test/`
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  committedTextOf,
  foldSystemMessages,
  surfaceOperationOf,
} from '../core/committed.js';

const NAME = 'prompt-setting:custom-prompt';
const OTHER = 'harness:identity';

/**
 * One `system/message` event with explicit source records.
 * @param options.texts - the message's content blocks.
 * @param options.sections - the source records.
 * @param options.reset - whether the message resets the set.
 * @param options.complete - whether the message marks a complete source.
 * @param options.surfaceOp - the surface operation.
 * @param options.turn - turn number.
 * @param options.step - step number.
 * @param options.seq - event sequence number.
 * @param options.legacy - omit `source.sections` (a pre-0.2.3 whole prompt).
 * @returns the event.
 */
function messageEvent({ texts = [''], sections = [], reset = false, complete = false, surfaceOp = 'append', turn = 1, step = 1, seq = 1, legacy = false }) {
  return {
    type: 'system/message',
    seq,
    time: 0,
    surfaceOp,
    data: {
      turn,
      step,
      message: {
        role: 'system',
        content: texts.map((text) => ({ type: 'text', text })),
        source: legacy
          ? { kind: 'system-prompt' }
          : { kind: 'system-prompt', reset, complete, sections },
      },
    },
  };
}

/** One active record pointing at content block 0. */
function active(name, order = 1000000, contentIndex = 0) {
  return { name, state: 'active', order, contentIndex };
}

test('committed: an empty fold has no sections and no pending rebuild', () => {
  assert.deepEqual(foldSystemMessages([]), { sections: [], complete: false, needsRebuild: false, messages: [] });
  assert.deepEqual(foldSystemMessages(undefined), { sections: [], complete: false, needsRebuild: false, messages: [] });
  assert.equal(committedTextOf(foldSystemMessages([]), NAME), null);
});

test('committed: the first admission records the section and its message', () => {
  const folded = foldSystemMessages([messageEvent({ texts: ['MINE'], sections: [active(NAME)] })]);
  assert.deepEqual(folded.sections, [{ name: NAME, order: 1000000, text: 'MINE', state: 'active' }]);
  assert.equal(committedTextOf(folded, NAME), 'MINE');
  assert.equal(folded.messages.length, 1);
  assert.equal(folded.messages[0].sections[0].state, 'active');
  assert.equal(folded.messages[0].sections[0].contentIndex, 0);
  assert.equal(folded.messages[0].sections[0].text, 'MINE');
});

test('committed: a change adds the delta and keeps the other sources', () => {
  const folded = foldSystemMessages([
    messageEvent({ seq: 1, texts: ['IDENTITY', 'MINE'], sections: [active(OTHER, 0, 0), active(NAME, 1000000, 1)] }),
    messageEvent({ seq: 2, turn: 2, step: 1, texts: ['CHANGED'], sections: [active(NAME)] }),
  ]);
  assert.deepEqual(folded.sections.map((section) => [section.name, section.text]), [[OTHER, 'IDENTITY'], [NAME, 'CHANGED']]);
  assert.equal(folded.messages.length, 2);
});

test('committed: an unchanged round commits no message and the fold keeps the text', () => {
  const first = messageEvent({ seq: 1, texts: ['MINE'], sections: [active(NAME)] });
  const folded = foldSystemMessages([first]);
  const unchanged = foldSystemMessages([first]);
  assert.deepEqual(unchanged.sections, folded.sections);
  assert.equal(unchanged.messages.length, 1, 'no second message exists, so no second entry appears');
});

test('committed: a retirement removes the section and records its notice', () => {
  const folded = foldSystemMessages([
    messageEvent({ seq: 1, texts: ['MINE'], sections: [active(NAME)] }),
    messageEvent({
      seq: 2,
      texts: [undefined, 'The earlier instructions no longer apply.'],
      sections: [{ name: NAME, state: 'retired', noticeIndex: [1] }],
    }),
  ]);
  assert.equal(committedTextOf(folded, NAME), null);
  const retired = folded.messages[1].sections[0];
  assert.equal(retired.state, 'retired');
  assert.equal(retired.contentIndex, null);
  assert.deepEqual(retired.notices, ['The earlier instructions no longer apply.']);
});

test('committed: a blank admitted text is revoked, not an active empty body (g-108)', () => {
  // The Host admits `text.trim()` and keeps the record with an empty text block;
  // the fold must present that as a third state, never as `active` + empty body.
  // `String.prototype.trim()` is the Host's own rule, so a full-width space
  // (`\u3000`) is emptiness exactly as it is there.
  assert.equal('\u3000'.trim(), '', 'the fixture is testing the same trim the Host applies');
  const blanks = ['', ' ', '\t', '\r\n', ' \t\r\n ', '\u3000', '\u3000 \n'];
  for (const blank of blanks) {
    const folded = foldSystemMessages([messageEvent({ texts: [blank], sections: [active(NAME)] })]);
    assert.deepEqual(
      folded.sections,
      [{ name: NAME, order: 1000000, text: '', state: 'revoked' }],
      `blank=${JSON.stringify(blank)}`,
    );
    assert.equal(
      committedTextOf(folded, NAME),
      '',
      'the delivery comparison still sees an empty committed text (no verdict change)',
    );
    assert.equal(folded.messages[0].sections[0].state, 'revoked', `record state for ${JSON.stringify(blank)}`);
    assert.equal(folded.messages[0].sections[0].text, '');
  }
});

test('committed: any visible character keeps a section active (g-108 negative control)', () => {
  for (const text of ['x', ' x ', '\u3000x\u3000', '0', '.']) {
    const folded = foldSystemMessages([messageEvent({ texts: [text], sections: [active(NAME)] })]);
    assert.deepEqual(
      folded.sections,
      [{ name: NAME, order: 1000000, text, state: 'active' }],
      `visible=${JSON.stringify(text)}`,
    );
    assert.equal(folded.messages[0].sections[0].state, 'active');
  }
});

test('committed: revoked and retired stay different states (g-108)', () => {
  const folded = foldSystemMessages([
    messageEvent({ seq: 1, texts: ['MINE', 'OTHER'], sections: [active(NAME), active(OTHER, 0, 1)] }),
    messageEvent({ seq: 2, texts: ['   '], sections: [active(NAME)] }),
    messageEvent({
      seq: 3,
      texts: [undefined, 'The earlier instructions no longer apply.'],
      sections: [{ name: OTHER, state: 'retired', noticeIndex: [1] }],
    }),
  ]);
  // Clearing keeps the name and marks it destroyed; retirement removes the name.
  assert.deepEqual(folded.sections, [{ name: NAME, order: 1000000, text: '', state: 'revoked' }]);
  assert.equal(folded.messages[1].sections[0].state, 'revoked');
  assert.equal(folded.messages[2].sections[0].state, 'retired');
  assert.equal(folded.messages[2].sections[0].text, null, 'a retired record carries no text');
  assert.equal(committedTextOf(folded, OTHER), null);
});

test('committed: a reset drops the previous set, and a rebuild ends with complete', () => {
  const folded = foldSystemMessages([
    messageEvent({ seq: 1, texts: ['IDENTITY', 'MINE'], sections: [active(OTHER, 0, 0), active(NAME, 1000000, 1)] }),
    messageEvent({
      seq: 2,
      reset: true,
      complete: true,
      texts: ['COMPLETE'],
      sections: [active(NAME, 1000000)],
    }),
  ]);
  assert.deepEqual(folded.sections, [{ name: NAME, order: 1000000, text: 'COMPLETE', state: 'active' }]);
  assert.equal(folded.complete, true);
  assert.equal(folded.needsRebuild, false);
  assert.equal(folded.messages[1].reset, true);
  assert.equal(folded.messages[1].complete, true);
});

test('committed: a legacy whole-prompt message drops the set and asks for a rebuild', () => {
  const folded = foldSystemMessages([
    messageEvent({ seq: 1, texts: ['MINE'], sections: [active(NAME)] }),
    messageEvent({ seq: 2, legacy: true, texts: ['WHOLE PROMPT'] }),
  ]);
  assert.deepEqual(folded.sections, []);
  assert.equal(folded.complete, false);
  assert.equal(folded.needsRebuild, true);
  assert.equal(folded.messages[1].sections.length, 0);
  assert.equal(folded.messages[1].text, 'WHOLE PROMPT');
});

test('committed: a retired record without a prior active one is a no-op', () => {
  const folded = foldSystemMessages([
    messageEvent({ texts: [''], sections: [{ name: NAME, state: 'retired', noticeIndex: [0] }] }),
  ]);
  assert.deepEqual(folded.sections, []);
});

test('committed: {seq, event} wrappers and raw events fold identically', () => {
  const event = messageEvent({ seq: 42, texts: ['MINE'], sections: [active(NAME)] });
  const wrapped = foldSystemMessages([{ seq: 42, event }]);
  assert.equal(wrapped.messages[0].seq, 42);
  assert.deepEqual(wrapped.sections, foldSystemMessages([event]).sections);
});

test('committed: the retained message list is bounded, newest last', () => {
  const events = [];
  for (let index = 1; index <= 5; index += 1) {
    events.push(messageEvent({ seq: index, texts: [`T${index}`], sections: [active(NAME)] }));
  }
  const folded = foldSystemMessages(events, { messageLimit: 2 });
  assert.deepEqual(folded.messages.map((message) => message.text), ['T4', 'T5']);
  assert.equal(committedTextOf(folded, NAME), 'T5');
});

test('committed: the surface operation has the two words the panel shows', () => {
  assert.equal(surfaceOperationOf({ surfaceOp: 'append' }), 'append');
  assert.equal(surfaceOperationOf({ surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 } }), 'replace');
  assert.equal(surfaceOperationOf({}), null);
});

test('committed: a compaction/summary sets needsRebuild, and the next normal delta keeps it pending', () => {
  const compacted = { type: 'compaction/summary', seq: 5, time: 0, data: {} };
  const folded = foldSystemMessages([
    messageEvent({ seq: 1, texts: ['MINE'], sections: [active(NAME)] }),
    compacted,
  ]);
  assert.equal(folded.needsRebuild, true);
  assert.deepEqual(folded.sections.map((section) => section.name), [NAME], 'the compacted state is still readable until the rebuild');
  assert.equal(folded.messages.length, 1, 'a compaction is not a system/message row');
  // A normal (non-reset) delta after compaction does NOT clear the pending flag.
  const after = foldSystemMessages([
    messageEvent({ seq: 1, texts: ['MINE'], sections: [active(NAME)] }),
    compacted,
    messageEvent({ seq: 6, texts: ['MINE2'], sections: [active(NAME)] }),
  ]);
  assert.equal(after.needsRebuild, true, 'only the reset-written rebuild ends it');
  assert.equal(committedTextOf(after, NAME), 'MINE2');
  // A reset message ends the pending rebuild.
  const rebuilt = foldSystemMessages([
    compacted,
    messageEvent({ seq: 7, reset: true, texts: ['R'], sections: [active(NAME)] }),
  ]);
  assert.equal(rebuilt.needsRebuild, false);
});

test('committed: an empty non-reset delta leaves the committed state unchanged', () => {
  const first = messageEvent({ seq: 1, complete: true, texts: ['MINE'], sections: [active(NAME)] });
  const empty = messageEvent({ seq: 2, texts: [], sections: [] });
  const folded = foldSystemMessages([first, empty]);
  assert.deepEqual(folded.sections, [{ name: NAME, order: 1000000, text: 'MINE', state: 'active' }]);
  assert.equal(folded.complete, true, 'complete is a state, not a property of the empty delta');
  assert.equal(folded.needsRebuild, false);
  assert.equal(folded.messages.length, 2, 'the empty event still appears in the panel history');
  assert.deepEqual(folded.messages[1].sections, []);
  // An empty RESET is different: it clears the set.
  const cleared = foldSystemMessages([first, messageEvent({ seq: 3, reset: true, texts: [], sections: [] })]);
  assert.deepEqual(cleared.sections, []);
  assert.equal(cleared.complete, false);
});
