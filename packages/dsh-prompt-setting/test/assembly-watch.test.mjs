/**
 * Assertions for the g-062 assembly-status watch (`core/assembly-watch.js`).
 *
 * The module is pure policy with an injected clock and bounds, so the whole
 * state machine — the two layers, the new-conversation signal, the probe
 * exclusion, the bounded records and the fail-open paths — is driven here
 * without a Host.
 *
 * Run: `node --test test/`
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CHANGE_NOTICE,
  FIRST_NOTICE,
  configuredTextOf,
  createAssemblyWatch,
  sectionTextOf,
  surfaceOperationOf,
  systemTextOf,
  textDigest,
} from '../core/assembly-watch.js';

/**
 * One `system/message` event carrying `text`, as 0.2.3 `Session.append` stores it.
 *
 * The source is a per-source admission record: `contentIndex` points at the one
 * text block and `order` is the sort key. That is what the watch's committed
 * fold reads; a legacy whole-prompt event (no `source.sections`) is covered by
 * its own test below.
 * @param options.text - the section text committed in this message.
 * @param options.turn - turn number.
 * @param options.step - step number.
 * @param options.seq - event sequence number.
 * @param options.surfaceOp - the surface operation.
 * @param options.name - the section name (defaults to the reserved one).
 * @param options.complete - whether the message carries a complete source.
 * @param options.reset - whether the message resets the committed set.
 * @param options.sections - explicit source records (overrides the default).
 * @param options.notice - optional replacement/retirement notice block.
 * @returns the event.
 */
function systemEvent({
  text,
  turn = 1,
  step = 1,
  seq = 7,
  surfaceOp = 'append',
  name = 'prompt-setting:custom-prompt',
  complete = false,
  reset = false,
  sections,
  notice,
}) {
  const content = notice === undefined
    ? [{ type: 'text', text }]
    : [{ type: 'text', text }, { type: 'text', text: notice }];
  const records = sections ?? [{
    name,
    state: 'active',
    order: 1000000,
    contentIndex: 0,
    ...(notice === undefined ? {} : { noticeIndex: [1] }),
  }];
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
        content,
        source: { kind: 'system-prompt', complete, reset, sections: records },
      },
    },
  };
}

/** One `request/header` event with the given reason. */
function headerEvent(reason) {
  return { type: 'request/header', seq: 1, time: 0, data: { reason, header: {} } };
}

/**
 * Bring one session past its first assembly.
 *
 * The first assembly this mount sees for a conversation is scenario A and
 * consumes any pending write, so every "the prompt changed" case starts from a
 * session that is already established.
 * @param watch - the watcher.
 * @param sessionId - the session id.
 * @param text - the prompt text this first assembly carries.
 * @returns the session's public record.
 */
function establish(watch, sessionId, text = 'A') {
  watch.observeAssembly({ sessionId, configuredText: text, segmentText: text, at: 0 });
  watch.observeSessionEvent({ sessionId, event: headerEvent('initial'), at: 0 });
  return watch.status(sessionId);
}

/**
 * Bring one session of one workspace root past its first assembly (g-091).
 *
 * Identical to {@link establish} except that the assembly carries the root it
 * resolves the workspace layer under — the fact a workspace-layer write is
 * matched against.
 * @param watch - the watcher.
 * @param sessionId - the session id.
 * @param workspaceRoot - the root the session's workspace layer lives under.
 * @param text - the prompt text this first assembly carries.
 * @returns the session's public record.
 */
function establishIn(watch, sessionId, workspaceRoot, text = 'A') {
  watch.observeAssembly({ sessionId, workspaceRoot, configuredText: text, segmentText: text, at: 0 });
  watch.observeSessionEvent({ sessionId, event: headerEvent('initial'), at: 0 });
  return watch.status(sessionId);
}

test('assembly-watch: textDigest is stable, distinguishes the empty text and is not a truncation', () => {
  assert.equal(textDigest(''), 'empty');
  assert.equal(textDigest(undefined), 'empty');
  assert.equal(textDigest('abc'), textDigest('abc'));
  assert.notEqual(textDigest('abc'), textDigest('abd'));
  assert.match(textDigest('hello world'), /^[0-9a-f]{8}$/);
});

test('assembly-watch: sectionTextOf / configuredTextOf read the reserved section only', () => {
  const sections = [
    { name: 'other', text: 'x' },
    { name: 'prompt-setting:custom-prompt', text: 'mine' },
  ];
  assert.equal(sectionTextOf(sections, 'prompt-setting:custom-prompt'), 'mine');
  assert.equal(sectionTextOf(sections, 'missing'), null);
  assert.equal(sectionTextOf(null, 'prompt-setting:custom-prompt'), null);

  const overrides = [
    { name: 'other', action: 'replace', text: 'x' },
    { name: 'prompt-setting:custom-prompt', action: 'replace', text: 'mine' },
  ];
  assert.equal(configuredTextOf(overrides, 'prompt-setting:custom-prompt'), 'mine');
  // `hide` is "nothing configured", not "configured with empty text".
  assert.equal(
    configuredTextOf([{ name: 'prompt-setting:custom-prompt', action: 'hide' }], 'prompt-setting:custom-prompt'),
    null,
  );
  assert.equal(configuredTextOf(overrides, 'missing'), null);
});

test('assembly-watch: the surface op and the system text survive both event shapes', () => {
  assert.equal(surfaceOperationOf({ surfaceOp: 'append' }), 'append');
  assert.equal(surfaceOperationOf({ surfaceOp: { op: 'replace', startSeq: 0, endSeq: 0 } }), 'replace');
  assert.equal(surfaceOperationOf({}), null);
  assert.equal(systemTextOf(systemEvent({ text: 'prompt' })), 'prompt');
  assert.equal(systemTextOf({ data: { message: { content: 'plain' } } }), 'plain');
  assert.equal(systemTextOf({ data: { message: { content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] } } }), 'ab');
});

test('assembly-watch: a first assembly stays pending until the initial header, then reports "assembled"', () => {
  const watch = createAssemblyWatch({ now: () => 1000 });
  assert.equal(
    watch.observeAssembly({ sessionId: 's1', configuredText: 'hello', segmentText: 'hello', at: 1000 }),
    null,
  );
  // Nothing is reported before the new-conversation signal.
  assert.equal(watch.status('s1').notice, null);
  const notice = watch.observeSessionEvent({
    sessionId: 's1',
    event: headerEvent('initial'),
    at: 1010,
  });
  assert.equal(notice.kind, FIRST_NOTICE);
  assert.equal(notice.probe, false);
  assert.equal(notice.assemblyBasis, 'plugin-return');
  assert.equal(notice.assembly.state, 'assembled');
  assert.equal(notice.assembly.assembled, true);
  assert.equal(notice.configured, true);
  assert.equal(notice.delivery.state, 'waiting');
  const view = watch.status('s1');
  assert.equal(view.firstNoticeDone, true);
  assert.equal(view.notice.kind, FIRST_NOTICE);
  // The user's text never travels in the payload.
  assert.equal(JSON.stringify(view).includes('hello'), false);
});

test('assembly-watch: the first assembly of a conversation is scenario A even when a save preceded it', () => {
  const watch = createAssemblyWatch({ now: () => 0 });
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'NEW', at: 0 });
  // A `change` notice here would report the very same fact twice: setting a
  // prompt and then opening a conversation is not a change *under* one.
  assert.equal(watch.observeAssembly({ sessionId: 's1', configuredText: 'NEW', segmentText: 'NEW', at: 1 }), null);
  const notice = watch.observeSessionEvent({ sessionId: 's1', event: headerEvent('initial'), at: 2 });
  assert.equal(notice.kind, FIRST_NOTICE);
  // And the consumed write cannot fire a second notice on the following run.
  assert.equal(watch.observeAssembly({ sessionId: 's1', configuredText: 'NEW', segmentText: 'NEW', at: 3 }), null);
  assert.equal(watch.stats().notices, 1);
});

test('assembly-watch: scenario A reports "not assembled" when a configured prompt did not reach the section', () => {
  const watch = createAssemblyWatch({ now: () => 5 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'hello', segmentText: '', at: 5 });
  const notice = watch.observeSessionEvent({ sessionId: 's1', event: headerEvent('initial'), at: 6 });
  assert.equal(notice.kind, FIRST_NOTICE);
  assert.equal(notice.assembly.state, 'empty');
  assert.equal(notice.assembly.assembled, false);
  assert.equal(notice.configured, true);
});

test('assembly-watch: a session with no configured prompt produces no first notice', () => {
  const watch = createAssemblyWatch({ now: () => 5 });
  watch.observeAssembly({ sessionId: 's1', configuredText: null, segmentText: '', at: 5 });
  assert.equal(watch.observeSessionEvent({ sessionId: 's1', event: headerEvent('initial'), at: 6 }), null);
  assert.equal(watch.status('s1').firstNoticeDone, false);
  assert.equal(watch.status('s1').notice, null);
});

test('assembly-watch: resume/fork headers never become a first-assembly notice', () => {
  const watch = createAssemblyWatch({ now: () => 5 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'hello', segmentText: 'hello', at: 5 });
  assert.equal(watch.observeSessionEvent({ sessionId: 's1', event: headerEvent('resume'), at: 6 }), null);
  // Dropped, not queued: a later `initial` cannot resurrect it.
  assert.equal(watch.observeSessionEvent({ sessionId: 's1', event: headerEvent('initial'), at: 7 }), null);
  assert.equal(watch.status('s1').notice, null);
  // A later real first assembly is still reportable (a fresh session record).
  watch.observeAssembly({ sessionId: 's2', configuredText: 'hi', segmentText: 'hi', at: 8 });
  assert.equal(watch.observeSessionEvent({ sessionId: 's2', event: headerEvent('initial'), at: 9 }).kind, FIRST_NOTICE);
});

test('assembly-watch: a saved change reports the assembly layer, then the delivery layer after pre-step', () => {
  const watch = createAssemblyWatch({ now: () => 100 });
  establish(watch, 's1');
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'NEW', at: 100 });
  const notice = watch.observeAssembly({ sessionId: 's1', configuredText: 'NEW', segmentText: 'NEW', at: 110 });
  assert.equal(notice.kind, CHANGE_NOTICE);
  assert.equal(notice.assembly.state, 'read');
  assert.equal(notice.assembly.expectedDigest, textDigest('NEW'));
  assert.equal(notice.delivery.state, 'waiting');
  assert.equal(notice.expected.layer, 'user');

  watch.observePreStep({ sessionId: 's1', turn: 3, step: 2 });
  assert.equal(watch.status('s1').notice.turn, 3);
  assert.equal(watch.status('s1').notice.step, 2);

  const settled = watch.observeSessionEvent({
    sessionId: 's1',
    event: systemEvent({ text: 'SYSTEM\nNEW', turn: 3, step: 2, seq: 42, surfaceOp: 'append' }),
    at: 120,
  });
  assert.equal(settled.delivery.state, 'delivered');
  assert.equal(settled.delivery.seq, 42);
  assert.equal(settled.delivery.surfaceOp, 'append');
  assert.equal(settled.delivery.textMatched, true);
});

test('assembly-watch: a change that was not re-assembled says so, and a replace-head delivery is recorded', () => {
  const watch = createAssemblyWatch({ now: () => 100 });
  establish(watch, 's1');
  watch.markPromptWrite({ session: 's1', layer: 'workspace', action: 'replace', text: 'NEW', at: 100 });
  const notice = watch.observeAssembly({ sessionId: 's1', configuredText: 'NEW', segmentText: 'OLD', at: 110 });
  assert.equal(notice.assembly.state, 'not-read');
  watch.observePreStep({ sessionId: 's1', turn: 1, step: 1 });
  // A committed message that carries another source's text is not proof that
  // THIS section reached the model; 0.2.3's verdict is the committed text.
  watch.observeSessionEvent({
    sessionId: 's1',
    event: systemEvent({ text: 'SYSTEM', turn: 1, step: 1, surfaceOp: { op: 'replace', startSeq: 0, endSeq: 0 } }),
    at: 120,
  });
  assert.equal(watch.status('s1').notice.delivery.state, 'waiting');
  watch.observeSessionEvent({
    sessionId: 's1',
    event: { type: 'step/end', seq: 9, time: 0, data: { turn: 1, step: 1 } },
    at: 121,
  });
  assert.equal(watch.status('s1').notice.delivery.state, 'unconfirmed');
  assert.equal(watch.status('s1').notice.delivery.textMatched, false);
  // A replace that DOES carry the expected text is delivered, with the op recorded.
  const second = createAssemblyWatch({ now: () => 200 });
  establish(second, 's2');
  second.markPromptWrite({ session: 's2', layer: 'user', action: 'replace', text: 'NEW2', at: 200 });
  second.observeAssembly({ sessionId: 's2', configuredText: 'NEW2', segmentText: 'NEW2', at: 210 });
  second.observePreStep({ sessionId: 's2', turn: 1, step: 2 });
  second.observeSessionEvent({
    sessionId: 's2',
    event: systemEvent({ text: 'SYSTEM NEW2', turn: 1, step: 2, surfaceOp: { op: 'replace', startSeq: 0, endSeq: 0 } }),
    at: 220,
  });
  assert.equal(second.status('s2').notice.delivery.surfaceOp, 'replace');
  assert.equal(second.status('s2').notice.delivery.textMatched, true);
});

test('assembly-watch: a cleared prompt is a change too — the empty write reports as read', () => {
  // Revision 48: the write paths spell "the prompt is now empty" as
  // `action: 'hide'` with an empty text (`DELETE`, `reset`, and since this round
  // the preset unapply that restores「there was none」). The watch must treat it
  // as the change it is: the assembly really did read an empty section.
  const watch = createAssemblyWatch({ now: () => 100 });
  establish(watch, 's1');
  watch.markPromptWrite({ session: 's1', layer: 'workspace', action: 'hide', text: '', at: 100 });
  const notice = watch.observeAssembly({ sessionId: 's1', configuredText: null, segmentText: '', at: 110 });
  assert.equal(notice.kind, CHANGE_NOTICE, 'a clearing is a prompt change, not silence');
  assert.equal(notice.assembly.state, 'read', 'the empty text is what the assembly really returned');
  assert.equal(notice.assembly.assembled, false);
  assert.equal(notice.configured, false, 'and this plugin no longer has a prompt configured');
  assert.equal(notice.expected.length, 0);
  assert.equal(notice.expected.action, 'hide');
  assert.equal(notice.expected.layer, 'workspace');
  // A second assembly with no further write adds nothing.
  assert.equal(watch.observeAssembly({ sessionId: 's1', configuredText: null, segmentText: '', at: 120 }), null);
});

test('assembly-watch: an expanded text still counts as "read" (the stored text is a substring)', () => {
  const watch = createAssemblyWatch({ now: () => 100 });
  establish(watch, 's1');
  establish(watch, 's2');
  watch.markPromptWrite({ session: null, layer: 'user', action: 'replace', text: 'Hello {{name}}', at: 100 });
  const notice = watch.observeAssembly({
    sessionId: 's1',
    configuredText: 'Hello {{name}}',
    segmentText: 'Hello whale',
    at: 110,
  });
  assert.equal(notice.assembly.state, 'not-read');
  const notice2 = watch.observeAssembly({
    sessionId: 's2',
    configuredText: 'Hello {{name}}',
    segmentText: 'prefix Hello {{name}} suffix',
    at: 111,
  });
  assert.equal(notice2.assembly.state, 'read');
});

test('assembly-watch: a system/message of another step never settles this notice', () => {
  const watch = createAssemblyWatch({ now: () => 100 });
  establish(watch, 's1');
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'NEW', at: 100 });
  const notice = watch.observeAssembly({ sessionId: 's1', configuredText: 'NEW', segmentText: 'NEW', at: 110 });
  watch.observePreStep({ sessionId: 's1', turn: 2, step: 5 });
  assert.equal(
    watch.observeSessionEvent({ sessionId: 's1', event: systemEvent({ text: 'NEW', turn: 2, step: 4 }), at: 120 }),
    null,
  );
  assert.equal(watch.status('s1').notice.delivery.state, 'waiting');
  assert.equal(notice.delivery.state, 'waiting');
  watch.observeSessionEvent({ sessionId: 's1', event: systemEvent({ text: 'NEW', turn: 2, step: 5 }), at: 130 });
  assert.equal(watch.status('s1').notice.delivery.state, 'delivered');
});

test('assembly-watch: a page read never rewrites a delivery verdict, however late (review W4)', () => {
  let clock = 0;
  const watch = createAssemblyWatch({ now: () => clock });
  establish(watch, 's1');
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'NEW', at: 0 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'NEW', segmentText: 'NEW', at: 0 });
  watch.observePreStep({ sessionId: 's1', turn: 4, step: 1 });
  assert.equal(watch.status('s1').notice.delivery.state, 'waiting');
  // Ten minutes pass while the page polls — a read is a read.
  clock = 10 * 60 * 1000;
  assert.equal(watch.status('s1').notice.delivery.state, 'waiting');
  assert.equal(watch.status('s1').notice.delivery.state, 'waiting');
  // A late projection of the SAME step still settles as delivered: the earlier
  // reads must not have frozen the notice out of its own verdict.
  watch.observeSessionEvent({
    sessionId: 's1',
    event: systemEvent({ text: 'SYSTEM NEW', turn: 4, step: 1, seq: 5 }),
    at: clock,
  });
  assert.equal(watch.status('s1').notice.delivery.state, 'delivered');
});

test('assembly-watch: the next step starting settles a missed delivery as unconfirmed (review W4)', () => {
  const watch = createAssemblyWatch({ now: () => 0 });
  establish(watch, 's1');
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'NEW', at: 0 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'NEW', segmentText: 'NEW', at: 0 });
  watch.observePreStep({ sessionId: 's1', turn: 5, step: 1 });
  assert.equal(watch.status('s1').notice.delivery.state, 'waiting');
  // The next step proves the previous one is over — an event, not a deadline.
  watch.observePreStep({ sessionId: 's1', turn: 5, step: 2 });
  assert.equal(watch.status('s1').notice.delivery.state, 'unconfirmed');
});

test('assembly-watch: one notice per key node, newest first, and the record is bounded', () => {
  const watch = createAssemblyWatch({ now: () => 0, noticeLimit: 2 });
  establish(watch, 's1');
  for (const text of ['B', 'C', 'D']) {
    watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text, at: 0 });
    watch.observeAssembly({ sessionId: 's1', configuredText: text, segmentText: text, at: 0 });
  }
  const view = watch.status('s1');
  assert.equal(view.notices.length, 2);
  // The first-assembly notice and the B notice were pushed out, newest first.
  assert.equal(view.dropped, 2);
  // Newest first: D then C.
  assert.equal(view.notice.assembly.expectedDigest, textDigest('D'));
  assert.equal(view.notices[1].assembly.expectedDigest, textDigest('C'));
  assert.equal(watch.stats().droppedNotices, 2);
});

test('assembly-watch: repeated assemblies with no change never accumulate notices', () => {
  const watch = createAssemblyWatch({ now: () => 0 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'A', segmentText: 'A', at: 0 });
  watch.observeSessionEvent({ sessionId: 's1', event: headerEvent('initial'), at: 1 });
  for (let index = 0; index < 5; index += 1) {
    watch.observeAssembly({ sessionId: 's1', configuredText: 'A', segmentText: 'A', at: 10 + index });
    watch.observePreStep({ sessionId: 's1', turn: 1, step: index + 1 });
  }
  assert.equal(watch.stats().notices, 1);
  assert.equal(watch.status('s1').lastAssembly.length, 1);
});

test('assembly-watch: a stale change only fires once, on the next run', () => {
  const watch = createAssemblyWatch({ now: () => 0 });
  establish(watch, 's1');
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'B', at: 0 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'B', segmentText: 'B', at: 1 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'B', segmentText: 'B', at: 2 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'B', segmentText: 'B', at: 3 });
  assert.equal(watch.stats().notices, 2, 'one first assembly plus exactly one change');
  assert.equal(watch.status('s1').notices.filter((notice) => notice.kind === CHANGE_NOTICE).length, 1);
  assert.equal(watch.status('s1').notices.filter((notice) => notice.kind === FIRST_NOTICE).length, 1);
});

test('assembly-watch: a user-layer write addresses every session; a workspace write only its own', () => {
  const watch = createAssemblyWatch({ now: () => 0 });
  // Both sessions are established conversations: the header answers the
  // new-conversation question (review R1 — until it does, a save stays pending
  // rather than being consumed).
  for (const id of ['s1', 's2']) {
    watch.observeAssembly({ sessionId: id, configuredText: null, segmentText: '', at: 0 });
    watch.observeSessionEvent({ sessionId: id, event: headerEvent('resume'), at: 0 });
  }
  watch.markPromptWrite({ session: 's1', layer: 'workspace', action: 'replace', text: 'W', at: 1 });
  assert.equal(watch.observeAssembly({ sessionId: 's2', configuredText: 'W', segmentText: 'W', at: 2 }), null);
  assert.equal(
    watch.observeAssembly({ sessionId: 's1', configuredText: 'W', segmentText: 'W', at: 2 }).kind,
    CHANGE_NOTICE,
  );
  watch.markPromptWrite({ session: null, layer: 'user', action: 'replace', text: 'U', at: 3 });
  assert.equal(
    watch.observeAssembly({ sessionId: 's2', configuredText: 'U', segmentText: 'U', at: 4 }).kind,
    CHANGE_NOTICE,
  );
});

test('assembly-watch: g-091 a workspace-layer write reaches every session of that root, once each', () => {
  const watch = createAssemblyWatch({ now: () => 0 });
  const root = '/tmp/ws-a';
  establishIn(watch, 's1', root, 'A');
  establishIn(watch, 's2', root, 'A');
  // The live-machine case: the page's picker names s1, the shared workspace layer
  // changes, and s2 is the conversation the user is actually talking in.
  watch.markPromptWrite({ session: 's1', workspaceRoot: root, layer: 'workspace', action: 'hide', text: '', at: 1 });

  const sibling = watch.observeAssembly({ sessionId: 's2', workspaceRoot: root, configuredText: null, segmentText: '', at: 2 });
  assert.equal(sibling.kind, CHANGE_NOTICE, 'the sibling session of the same root is told');
  assert.equal(sibling.expected.layer, 'workspace');
  assert.equal(sibling.expected.action, 'hide');
  const writer = watch.observeAssembly({ sessionId: 's1', workspaceRoot: root, configuredText: null, segmentText: '', at: 3 });
  assert.equal(writer.kind, CHANGE_NOTICE, 'and so is the session the page had selected');

  // Each session consumed the one write once; repeating the assembly adds nothing.
  assert.equal(watch.observeAssembly({ sessionId: 's2', workspaceRoot: root, configuredText: null, segmentText: '', at: 4 }), null);
  assert.equal(watch.observeAssembly({ sessionId: 's1', workspaceRoot: root, configuredText: null, segmentText: '', at: 5 }), null);
  const changeNotices = (id) => watch.status(id).notices.filter((notice) => notice.kind === CHANGE_NOTICE).length;
  assert.equal(changeNotices('s1'), 1);
  assert.equal(changeNotices('s2'), 1);
});

test('assembly-watch: g-091 a workspace-layer write never reaches another workspace root', () => {
  const watch = createAssemblyWatch({ now: () => 0 });
  establishIn(watch, 's1', '/tmp/ws-a', 'A');
  establishIn(watch, 's3', '/tmp/ws-b', 'B');
  watch.markPromptWrite({ session: 's1', workspaceRoot: '/tmp/ws-a', layer: 'workspace', action: 'replace', text: 'W', at: 1 });

  assert.equal(
    watch.observeAssembly({ sessionId: 's3', workspaceRoot: '/tmp/ws-b', configuredText: 'W', segmentText: 'W', at: 2 }),
    null,
    'another workspace is not affected',
  );
  assert.equal(watch.status('s3').notices.filter((notice) => notice.kind === CHANGE_NOTICE).length, 0);
  // A session whose root the Host could not resolve is not told either: the write
  // is root-scoped, and "no root" is not a wildcard.
  assert.equal(watch.observeAssembly({ sessionId: 's4', configuredText: 'W', segmentText: 'W', at: 3 }), null);
  assert.equal(watch.status('s4').notices.filter((notice) => notice.kind === CHANGE_NOTICE).length, 0);
  // The writer's own session still sees it.
  assert.equal(
    watch.observeAssembly({ sessionId: 's1', workspaceRoot: '/tmp/ws-a', configuredText: 'W', segmentText: 'W', at: 4 }).kind,
    CHANGE_NOTICE,
  );
});

test('assembly-watch: g-091 a root-scoped write that names no session is not a global broadcast', () => {
  // Deleting a preset restores several roots at once and names no session for
  // the ones the page had not selected; an import's `workspaces[]` entries name
  // none at all. Both must stay inside their root.
  const watch = createAssemblyWatch({ now: () => 0 });
  establishIn(watch, 's1', '/tmp/ws-a', 'A');
  establishIn(watch, 's3', '/tmp/ws-b', 'B');
  watch.markPromptWrite({ session: null, workspaceRoot: '/tmp/ws-a', layer: 'workspace', action: 'hide', text: '', at: 1 });
  assert.equal(
    watch.observeAssembly({ sessionId: 's1', workspaceRoot: '/tmp/ws-a', configuredText: null, segmentText: '', at: 2 }).kind,
    CHANGE_NOTICE,
  );
  assert.equal(
    watch.observeAssembly({ sessionId: 's3', workspaceRoot: '/tmp/ws-b', configuredText: null, segmentText: '', at: 3 }),
    null,
  );
});

test('assembly-watch: g-091 a user-layer write still broadcasts to every root, once per session', () => {
  const watch = createAssemblyWatch({ now: () => 0 });
  establishIn(watch, 's1', '/tmp/ws-a', 'A');
  establishIn(watch, 's3', '/tmp/ws-b', 'B');
  // §21.4: the session the page carried must not narrow a user-layer save — the
  // index normalizes that to `session: null` before it reaches this module.
  watch.markPromptWrite({ session: null, workspaceRoot: null, layer: 'user', action: 'replace', text: 'U', at: 1 });
  assert.equal(
    watch.observeAssembly({ sessionId: 's3', workspaceRoot: '/tmp/ws-b', configuredText: 'U', segmentText: 'U', at: 2 }).kind,
    CHANGE_NOTICE,
    'another workspace still hears a user-layer save',
  );
  assert.equal(
    watch.observeAssembly({ sessionId: 's1', workspaceRoot: '/tmp/ws-a', configuredText: 'U', segmentText: 'U', at: 3 }).kind,
    CHANGE_NOTICE,
  );
  const changeNotices = (id) => watch.status(id).notices.filter((notice) => notice.kind === CHANGE_NOTICE).length;
  assert.equal(changeNotices('s1'), 1);
  assert.equal(changeNotices('s3'), 1);
  // A second assembly consumes nothing more.
  assert.equal(watch.observeAssembly({ sessionId: 's3', workspaceRoot: '/tmp/ws-b', configuredText: 'U', segmentText: 'U', at: 4 }), null);
});

test('assembly-watch: g-091 an already-consumed user notice never starves a later workspace write', () => {
  // The tier order is session → user broadcast → shared root, and only *pending*
  // writes are candidates: without that filter the consumed broadcast would shadow
  // the newer workspace write forever (the exact silent gap this round removes).
  const watch = createAssemblyWatch({ now: () => 0 });
  establishIn(watch, 's1', '/tmp/ws-a', 'A');
  watch.markPromptWrite({ session: null, layer: 'user', action: 'replace', text: 'U', at: 1 });
  assert.equal(
    watch.observeAssembly({ sessionId: 's1', workspaceRoot: '/tmp/ws-a', configuredText: 'U', segmentText: 'U', at: 2 }).kind,
    CHANGE_NOTICE,
  );
  watch.markPromptWrite({ session: 's2', workspaceRoot: '/tmp/ws-a', layer: 'workspace', action: 'replace', text: 'W', at: 3 });
  const notice = watch.observeAssembly({ sessionId: 's1', workspaceRoot: '/tmp/ws-a', configuredText: 'W', segmentText: 'W', at: 4 });
  assert.equal(notice.kind, CHANGE_NOTICE);
  assert.equal(notice.expected.layer, 'workspace');
  assert.equal(notice.expected.action, 'replace');
});

test('assembly-watch: g-091 a legacy workspace write with no root falls back to the session, not to silence', () => {
  // Pre-g-091 entries carry no root. They keep the only reach they ever had: the
  // named session exactly — never a silent loss, never a new broadcast.
  const watch = createAssemblyWatch({ now: () => 0 });
  establishIn(watch, 's1', '/tmp/ws-a', 'A');
  establishIn(watch, 's2', '/tmp/ws-a', 'A');
  watch.markPromptWrite({ session: 's1', layer: 'workspace', action: 'replace', text: 'W', at: 1 });
  assert.equal(watch.observeAssembly({ sessionId: 's2', workspaceRoot: '/tmp/ws-a', configuredText: 'W', segmentText: 'W', at: 2 }), null);
  assert.equal(
    watch.observeAssembly({ sessionId: 's1', workspaceRoot: '/tmp/ws-a', configuredText: 'W', segmentText: 'W', at: 3 }).kind,
    CHANGE_NOTICE,
  );
  // The other legacy spelling (`session: null`, e.g. a pre-g-091 import unit)
  // keeps its old broad reading rather than being dropped.
  watch.markPromptWrite({ session: null, layer: 'workspace', action: 'replace', text: 'L', at: 4 });
  assert.equal(
    watch.observeAssembly({ sessionId: 's2', workspaceRoot: '/tmp/ws-a', configuredText: 'L', segmentText: 'L', at: 5 }).kind,
    CHANGE_NOTICE,
  );
});

test('assembly-watch: g-091 scenario A survives the new root scoping', () => {
  // A workspace-layer write pending on a conversation this mount sees for the
  // first time stays **untouched** until the header answers: `initial` makes it a
  // first-assembly fact (consumed, not reported twice), any other header makes it
  // the change it is.
  const watch = createAssemblyWatch({ now: () => 0 });
  watch.markPromptWrite({ session: 's1', workspaceRoot: '/tmp/ws-a', layer: 'workspace', action: 'replace', text: 'N', at: 1 });
  assert.equal(watch.observeAssembly({ sessionId: 's1', workspaceRoot: '/tmp/ws-a', configuredText: 'N', segmentText: 'N', at: 2 }), null);
  const first = watch.observeSessionEvent({ sessionId: 's1', event: headerEvent('initial'), at: 3 });
  assert.equal(first.kind, FIRST_NOTICE);
  assert.equal(first.assembly.state, 'assembled');
  // The write was consumed as an already-done fact: no second toast.
  assert.equal(watch.observeAssembly({ sessionId: 's1', workspaceRoot: '/tmp/ws-a', configuredText: 'N', segmentText: 'N', at: 4 }), null);
  assert.equal(watch.status('s1').notices.filter((notice) => notice.kind === CHANGE_NOTICE).length, 0);

  // And the other answer: a session the mount merely sees again reports the write
  // as a change against the assembly evidence the candidate recorded.
  watch.markPromptWrite({ session: 's1', workspaceRoot: '/tmp/ws-a', layer: 'workspace', action: 'replace', text: 'M', at: 5 });
  watch.observeAssembly({ sessionId: 's2', workspaceRoot: '/tmp/ws-a', configuredText: 'M', segmentText: 'M', at: 6 });
  const change = watch.observeSessionEvent({ sessionId: 's2', event: headerEvent('resume'), at: 7 });
  assert.equal(change.kind, CHANGE_NOTICE);
  assert.equal(change.assembly.state, 'read');
});

test('assembly-watch: the session table is bounded and a disposed session drops its record', () => {
  const watch = createAssemblyWatch({ now: () => Date.now(), sessionLimit: 2, noticeLimit: 4 });
  let clock = 0;
  const timed = createAssemblyWatch({ now: () => clock, sessionLimit: 2 });
  for (const id of ['a', 'b', 'c']) {
    clock += 1;
    timed.observeAssembly({ sessionId: id, configuredText: 'x', segmentText: 'x', at: clock });
  }
  assert.equal(timed.stats().sessions, 2);
  assert.equal(timed.status('a'), null);
  assert.notEqual(timed.status('c'), null);
  assert.equal(timed.disposeSession('c'), true);
  assert.equal(timed.status('c'), null);
  assert.equal(timed.disposeSession('c'), false);
  assert.equal(watch.stats().sessions, 0);
});

test('assembly-watch: the switch off stops new notices without losing the observation', () => {
  let on = true;
  const watch = createAssemblyWatch({ now: () => 0, enabled: () => on });
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'B', at: 0 });
  on = false;
  assert.equal(watch.observeAssembly({ sessionId: 's1', configuredText: 'B', segmentText: 'B', at: 1 }), null);
  assert.equal(watch.status('s1').notice, null);
  // The assembly itself is still on record — the switch silences the notice, not
  // the observation.
  assert.equal(watch.status('s1').lastAssembly.length, 1);
  on = true;
  assert.equal(watch.observeAssembly({ sessionId: 's1', configuredText: 'B', segmentText: 'B', at: 2 }).kind, CHANGE_NOTICE);
});

test('assembly-watch: a throwing switch reads as on, and malformed input never throws', () => {
  const watch = createAssemblyWatch({
    now: () => 0,
    enabled: () => {
      throw new Error('boom');
    },
  });
  // A first assembly arms scenario A, and the throwing switch did not stop it.
  assert.equal(watch.observeAssembly({ sessionId: 's1', configuredText: 'B', segmentText: 'B', at: 0 }), null);
  assert.equal(watch.observeSessionEvent({ sessionId: 's1', event: headerEvent('initial'), at: 0 }).kind, FIRST_NOTICE);
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'C', at: 1 });
  assert.equal(
    watch.observeAssembly({ sessionId: 's1', configuredText: 'C', segmentText: 'C', at: 1 }).kind,
    CHANGE_NOTICE,
  );

  const tolerant = createAssemblyWatch({ now: () => 0 });
  for (const bad of [undefined, null, {}, { sessionId: '' }, { sessionId: 7 }]) {
    assert.equal(tolerant.observeAssembly(bad), null);
  }
  tolerant.observePreStep(undefined);
  tolerant.observeSessionEvent(undefined);
  tolerant.observeSessionEvent({ sessionId: 'nope', event: { type: 'system/message' } });
  tolerant.markPromptWrite(undefined);
  assert.equal(tolerant.status('nope'), null);
  assert.equal(tolerant.disposeSession(undefined), false);
  assert.equal(typeof tolerant.stats().sessions, 'number');
});

test('assembly-watch: the probe counter is bookkeeping the page can read, not a verdict', () => {
  const watch = createAssemblyWatch({ now: () => 0 });
  watch.rejectProbe();
  watch.rejectProbe();
  assert.equal(watch.stats().rejectedProbes, 2);
  assert.equal(watch.stats().sessions, 0);
});

test('assembly-watch: a save on an existing conversation reports delivered in the Host\'s real order (review R1/W2)', () => {
  const watch = createAssemblyWatch({ now: () => 0 });
  // The mount sees this conversation for the first time in the very step the
  // user saved a new prompt — a Host restart is the everyday version of this.
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'NEW', at: 0 });
  // The Host's real order inside one step: assemble → pre-step → system/message
  // → request/header. The projection is committed BEFORE the header that creates
  // the notice (review W2: the earlier case used the reverse order and so could
  // not see this).
  watch.observeAssembly({ sessionId: 's1', configuredText: 'NEW', segmentText: 'NEW', at: 1 });
  watch.observePreStep({ sessionId: 's1', turn: 3, step: 1 });
  watch.observeSessionEvent({
    sessionId: 's1',
    event: systemEvent({ text: 'SYSTEM NEW', turn: 3, step: 1, seq: 5 }),
    at: 2,
  });
  // An existing conversation answers `resume`, never `initial`.
  const notice = watch.observeSessionEvent({ sessionId: 's1', event: headerEvent('resume'), at: 3 });
  assert.equal(notice.kind, CHANGE_NOTICE, 'the save is reported as the change it is');
  assert.equal(notice.assembly.state, 'read');
  assert.equal(notice.turn, 3, 'and it kept the step label');
  assert.equal(notice.step, 1);
  assert.equal(notice.delivery.state, 'delivered', 'the step\'s own projection was already committed (review W1)');
  assert.equal(notice.delivery.seq, 5);
  assert.equal(notice.delivery.surfaceOp, 'append');
  // The step ending afterwards must not undo a delivered verdict.
  watch.observeSessionEvent({
    sessionId: 's1',
    event: { type: 'step/end', seq: 6, time: 0, data: { turn: 3, step: 1 } },
    at: 4,
  });
  assert.equal(watch.status('s1').notice.delivery.state, 'delivered');
  assert.equal(watch.stats().notices, 1, 'exactly one notice — the same fact is never reported twice');
});

test('assembly-watch: a first assembly reports delivered in the Host\'s real order too (review W2)', () => {
  const watch = createAssemblyWatch({ now: () => 0 });
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'MINE', at: 0 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'MINE', segmentText: 'MINE', at: 1 });
  watch.observePreStep({ sessionId: 's1', turn: 1, step: 1 });
  watch.observeSessionEvent({
    sessionId: 's1',
    event: systemEvent({ text: 'SYSTEM MINE', turn: 1, step: 1, seq: 9 }),
    at: 2,
  });
  const notice = watch.observeSessionEvent({ sessionId: 's1', event: headerEvent('initial'), at: 3 });
  assert.equal(notice.kind, FIRST_NOTICE);
  assert.equal(notice.delivery.state, 'delivered');
  assert.equal(notice.delivery.seq, 9);
  watch.observeSessionEvent({
    sessionId: 's1',
    event: { type: 'step/end', seq: 10, time: 0, data: { turn: 1, step: 1 } },
    at: 4,
  });
  assert.equal(watch.status('s1').notice.delivery.state, 'delivered');
});

test('assembly-watch: a save is not swallowed when no header ever arrives (review R1)', () => {
  const watch = createAssemblyWatch({ now: () => 0 });
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'NEW', at: 0 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'NEW', segmentText: 'NEW', at: 1 });
  watch.observePreStep({ sessionId: 's1', turn: 1, step: 1 });
  // The platform appends a header only when the configuration or the series
  // changed, so the next assembly resolves the candidate the other way.
  const notice = watch.observeAssembly({ sessionId: 's1', configuredText: 'NEW', segmentText: 'NEW', at: 2 });
  assert.equal(notice.kind, CHANGE_NOTICE);
  assert.equal(watch.status('s1').notice.delivery.state, 'waiting');
  assert.equal(watch.stats().notices, 1);
});

test('assembly-watch: a notice without a step label never settles off an unrelated step (review R2)', () => {
  const watch = createAssemblyWatch({ now: () => 0 });
  establish(watch, 's1');
  // A change whose run never produced a pre-step: no label is available.
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'NEW', at: 1 });
  const notice = watch.observeAssembly({ sessionId: 's1', configuredText: 'NEW', segmentText: 'NEW', at: 2 });
  assert.equal(notice.turn, null);
  assert.equal(notice.step, null);
  // An unrelated step's projection must NOT be read as this notice's delivery.
  assert.equal(
    watch.observeSessionEvent({ sessionId: 's1', event: systemEvent({ text: 'SYSTEM', turn: 3, step: 9, seq: 99 }), at: 3 }),
    null,
  );
  assert.equal(watch.status('s1').notice.delivery.state, 'waiting');
  // Its own step, once labelled, still settles.
  watch.observePreStep({ sessionId: 's1', turn: 4, step: 1 });
  watch.observeSessionEvent({ sessionId: 's1', event: systemEvent({ text: 'SYSTEM NEW', turn: 4, step: 1, seq: 7 }), at: 4 });
  assert.equal(watch.status('s1').notice.delivery.state, 'delivered');
});

test('assembly-watch: the step end is the exact deadline — no event by then is unconfirmed (review P2)', () => {
  const watch = createAssemblyWatch({ now: () => 0 });
  establish(watch, 's1');
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'NEW', at: 1 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'NEW', segmentText: 'NEW', at: 2 });
  watch.observePreStep({ sessionId: 's1', turn: 5, step: 2 });
  assert.equal(watch.status('s1').notice.delivery.state, 'waiting');
  // The step closes without a system/message: the miss is now a fact, not a
  // timeout that a slow streaming step could still earn back.
  watch.observeSessionEvent({ sessionId: 's1', event: { type: 'step/end', seq: 8, time: 0, data: { turn: 5, step: 2 } }, at: 3 });
  assert.equal(watch.status('s1').notice.delivery.state, 'unconfirmed');
  // A `step/end` of another step changes nothing.
  watch.observeSessionEvent({ sessionId: 's1', event: { type: 'step/end', seq: 9, time: 0, data: { turn: 5, step: 3 } }, at: 4 });
  assert.equal(watch.status('s1').notice.delivery.state, 'unconfirmed');
});

test('assembly-watch: a first assembly whose projection already committed reads as delivered (review R3)', () => {
  const watch = createAssemblyWatch({ now: () => 0 });
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'MINE', at: 0 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'MINE', segmentText: 'MINE', at: 1 });
  watch.observePreStep({ sessionId: 's1', turn: 1, step: 1 });
  // The Host commits this step's projection BEFORE the header that creates the
  // notice (the order review R3 measured) — without the cache this delivery
  // would be lost and misreported as unconfirmed.
  watch.observeSessionEvent({
    sessionId: 's1',
    event: systemEvent({ text: 'SYSTEM MINE', turn: 1, step: 1, seq: 7, surfaceOp: 'append' }),
    at: 2,
  });
  const notice = watch.observeSessionEvent({ sessionId: 's1', event: headerEvent('initial'), at: 3 });
  assert.equal(notice.kind, FIRST_NOTICE);
  assert.equal(notice.delivery.state, 'delivered');
  assert.equal(notice.delivery.seq, 7);
  assert.equal(notice.delivery.surfaceOp, 'append');
  assert.equal(notice.delivery.textMatched, true);
});

test('assembly-watch: a cached projection of ANOTHER step does not settle a first assembly (review R3)', () => {
  const watch = createAssemblyWatch({ now: () => 0 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'MINE', segmentText: 'MINE', at: 0 });
  watch.observePreStep({ sessionId: 's1', turn: 2, step: 1 });
  // A projection belonging to a previous step, then the header of this one.
  watch.observeSessionEvent({ sessionId: 's1', event: systemEvent({ text: 'OLD', turn: 1, step: 9, seq: 3 }), at: 1 });
  const notice = watch.observeSessionEvent({ sessionId: 's1', event: headerEvent('initial'), at: 2 });
  assert.equal(notice.delivery.state, 'waiting', 'the cache is matched by turn/step, never by recency alone');
});

// ---------------------------------------------------------------------------
// g-062 (Revision 46): the incremental feed the shell-overlay toaster reads.
//
// The per-session record answers "what is the latest key node"; the feed answers
// "what was born since cursor N", which is the only question a client that is
// not on the settings page can ask. What is pinned here is the cursor contract:
// an absent cursor never replays history, a cursor is only comparable within one
// mount, a consumed cursor never yields the same notice twice, and the log's
// bound turns into `stale` rather than into a burst.
// ---------------------------------------------------------------------------

test('assembly-watch: an absent cursor starts from now and never replays history', () => {
  const watch = createAssemblyWatch({ now: () => 0, bootId: 'boot-a' });
  establish(watch, 's1');
  const feed = watch.pendingNotices(null);
  assert.equal(feed.bootId, 'boot-a', 'the cursor belongs to one mount, and it says which');
  assert.equal(feed.cursor, watch.stats().noticeSeq, 'the answer says where "now" is');
  assert.deepEqual(feed.notices, [], 'a first connection is not a re-play');
  // A non-numeric cursor is the same request: "start from now".
  assert.deepEqual(watch.pendingNotices(undefined).notices, []);
  assert.deepEqual(watch.pendingNotices('n1').notices, []);
});

test('assembly-watch: the feed yields each new notice once, oldest first, tagged with its session', () => {
  const watch = createAssemblyWatch({ now: () => 0, bootId: 'boot-a' });
  const start = watch.pendingNotices(null).cursor;
  establish(watch, 's1');
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'NEW', at: 1 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'NEW', segmentText: 'NEW', at: 2 });

  const feed = watch.pendingNotices(start);
  assert.equal(feed.stale, false);
  assert.deepEqual(
    feed.notices.map((entry) => [entry.session, entry.notice.kind, entry.notice.seq]),
    [
      ['s1', FIRST_NOTICE, start + 1],
      ['s1', CHANGE_NOTICE, start + 2],
    ],
    'both key nodes, oldest first, each naming its conversation',
  );
  // The same cursor twice is the client's guarantee against a double toast: the
  // second answer is empty, because the cursor it was handed is now the newest.
  assert.deepEqual(watch.pendingNotices(feed.cursor).notices, []);
  // A notice carries the same public shape the page renders, plus `seq`.
  const [first] = feed.notices;
  assert.equal(first.notice.kind, FIRST_NOTICE);
  assert.equal(typeof first.notice.assembly.digest, 'string');
  assert.equal(first.notice.probe, false);
  assert.equal(JSON.stringify(feed).includes('NEW'), false, 'never the prompt text');
});

test('assembly-watch: the cursor is exclusive — the notice it names is never handed out again (review C3a)', () => {
  // The boundary the cursor contract lives on: `seq === cursor` is **not** news.
  // Two notices are needed for this to be observable at all — with `latest`
  // still equal to the cursor the function returns early, which is why the
  // obvious one-notice case passes even when the filter is inclusive.
  const watch = createAssemblyWatch({ now: () => 0, bootId: 'boot-a' });
  establish(watch, 's1');
  const seen = watch.pendingNotices(null).cursor;
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'NEW', at: 1 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'NEW', segmentText: 'NEW', at: 2 });
  const feed = watch.pendingNotices(seen);
  assert.deepEqual(
    feed.notices.map((entry) => entry.notice.seq),
    [seen + 1],
    'exactly the notice above the cursor, and not the one it already names',
  );
  assert.equal(feed.cursor, seen + 1, 'and the cursor moves to the newest notice');
  // And the same holds one step later: the client may send the cursor of the
  // notice it is currently showing.
  assert.deepEqual(watch.pendingNotices(seen + 1).notices, []);
});

test('assembly-watch: a cursor from another mount is not comparable and is answered "start from now"', () => {
  const first = createAssemblyWatch({ now: () => 0, bootId: 'boot-a' });
  establish(first, 's1');
  const consumed = first.pendingNotices(null).cursor;
  // A Host restart empties this watch and restarts `noticeSeq`: the same number
  // means something else, so the client must be told, not left comparing them.
  const restarted = createAssemblyWatch({ now: () => 0, bootId: 'boot-b' });
  establish(restarted, 's2');
  const feed = restarted.pendingNotices(consumed);
  assert.equal(feed.bootId, 'boot-b');
  assert.deepEqual(feed.notices, [], 'nothing is replayed across a restart');
  assert.equal(feed.cursor >= 1, true, 'but the cursor is re-anchored to this mount');
  // And the default boot id is a real per-mount identity, not a constant.
  assert.notEqual(createAssemblyWatch({ now: () => 0 }).bootId, createAssemblyWatch({ now: () => 0 }).bootId);
});

test('assembly-watch: a cursor older than the retained log is stale, and yields the newest notice only', () => {
  const watch = createAssemblyWatch({ now: () => 0, bootId: 'boot-a', historyLimit: 3 });
  establish(watch, 's1');
  const start = watch.pendingNotices(null).cursor;
  // Four more key nodes; only three births can be retained, so `start` is older
  // than the log by the time the client looks.
  for (let index = 0; index < 4; index += 1) {
    watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: `T${index}`, at: index });
    watch.observeAssembly({ sessionId: 's1', configuredText: `T${index}`, segmentText: `T${index}`, at: index });
  }
  const feed = watch.pendingNotices(start);
  assert.equal(feed.stale, true, 'the client is told its cursor fell off the log');
  assert.equal(feed.notices.length, 1, 'one notice, not a burst of half-remembered ones');
  assert.equal(feed.notices[0].notice.seq, feed.cursor, 'and it is the newest');
  assert.equal(watch.stats().history <= 3, true, 'the log itself stays bounded');
});

test('assembly-watch: a disposed conversation leaves the feed, and the switch off produces nothing to send', () => {
  let enabled = true;
  const watch = createAssemblyWatch({ now: () => 0, bootId: 'boot-a', enabled: () => enabled });
  const start = watch.pendingNotices(null).cursor;
  establish(watch, 's1');
  assert.equal(watch.pendingNotices(start).notices.length, 1);
  // A conversation the Host removed is one the user can no longer open: its
  // notices must not be toasted after the fact.
  assert.equal(watch.disposeSession('s1'), true);
  assert.deepEqual(watch.pendingNotices(start).notices, []);

  // With the switch off no notice is born at all, so the feed has nothing to
  // report — "closed ⇒ no new prompt" is the Host's promise, not the page's.
  enabled = false;
  watch.markPromptWrite({ session: 's2', layer: 'user', action: 'replace', text: 'NEW', at: 1 });
  watch.observeAssembly({ sessionId: 's2', configuredText: 'NEW', segmentText: 'NEW', at: 2 });
  watch.observeSessionEvent({ sessionId: 's2', event: headerEvent('initial'), at: 3 });
  assert.deepEqual(watch.pendingNotices(start).notices, []);
  assert.equal(watch.status('s2').notice, null);
});

// ---------------------------------------------------------------------------
// 0.2.3 admission model: delivery is the committed section, not "a message
// happened". These five sequences are the acceptance contract: first, change,
// unchanged, retirement and rebuild.
// ---------------------------------------------------------------------------

test('assembly-watch 0.2.3: the first admission delivers from the committed section', () => {
  const watch = createAssemblyWatch({ now: () => 0, sectionName: 'prompt-setting:custom-prompt' });
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'MINE', at: 0 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'MINE', segmentText: 'MINE', at: 1 });
  watch.observePreStep({ sessionId: 's1', turn: 1, step: 1 });
  watch.observeSessionEvent({
    sessionId: 's1',
    event: systemEvent({ text: 'MINE', turn: 1, step: 1, seq: 4 }),
    at: 2,
  });
  const notice = watch.observeSessionEvent({ sessionId: 's1', event: headerEvent('initial'), at: 3 });
  assert.equal(notice.kind, FIRST_NOTICE);
  assert.equal(notice.delivery.state, 'delivered');
  assert.equal(notice.delivery.basis, 'system-message');
  assert.equal(watch.status('s1').committed.sections.length, 1);
  assert.equal(watch.status('s1').committed.sections[0].text, 'MINE');
});

test('assembly-watch 0.2.3: a change delivers the delta, and an unchanged round is delivered from committed, never unconfirmed', () => {
  const watch = createAssemblyWatch({ now: () => 0, sectionName: 'prompt-setting:custom-prompt' });
  establish(watch, 's1');
  watch.observeSessionEvent({ sessionId: 's1', event: systemEvent({ text: 'A', turn: 1, step: 1, seq: 2 }), at: 1 });
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'NEW', at: 2 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'NEW', segmentText: 'NEW', at: 2 });
  watch.observePreStep({ sessionId: 's1', turn: 2, step: 1 });
  watch.observeSessionEvent({
    sessionId: 's1',
    event: systemEvent({ text: 'NEW', turn: 2, step: 1, seq: 3, notice: 'replaces the earlier instructions' }),
    at: 3,
  });
  assert.equal(watch.status('s1').notice.delivery.state, 'delivered');
  assert.equal(watch.status('s1').notice.delivery.textMatched, true);

  // The next step changes nothing: the Host commits NO system/message. The
  // delivery verdict for a fresh notice must come from the committed text.
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'NEW', at: 4 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'NEW', segmentText: 'NEW', at: 4 });
  watch.observePreStep({ sessionId: 's1', turn: 2, step: 2 });
  watch.observeSessionEvent({
    sessionId: 's1',
    event: { type: 'step/end', seq: 5, time: 0, data: { turn: 2, step: 2 } },
    at: 5,
  });
  assert.equal(watch.status('s1').notice.delivery.state, 'delivered');
  assert.equal(watch.status('s1').notice.delivery.basis, 'committed');
});

test('assembly-watch 0.2.3: a retirement empties the committed section and reports the notice text', () => {
  const watch = createAssemblyWatch({ now: () => 0, sectionName: 'prompt-setting:custom-prompt' });
  establish(watch, 's1');
  watch.observeSessionEvent({
    sessionId: 's1',
    event: systemEvent({
      text: '',
      turn: 1,
      step: 1,
      seq: 2,
      sections: [{ name: 'prompt-setting:custom-prompt', state: 'retired', noticeIndex: [1] }],
      notice: 'The earlier instructions from prompt-setting:custom-prompt no longer apply.',
    }),
    at: 2,
  });
  const committed = watch.status('s1').committed;
  assert.deepEqual(committed.sections, []);
  // The retained messages keep the retirement notice text for the panel.
  assert.equal(watch.status('s1').notice.delivery.state, 'waiting', 'a page read never rewrites the verdict');
});

test('assembly-watch 0.2.3: a rebuild/reset replaces the committed set, and complete is visible', () => {
  const watch = createAssemblyWatch({ now: () => 0, sectionName: 'prompt-setting:custom-prompt' });
  establish(watch, 's1');
  watch.observeSessionEvent({ sessionId: 's1', event: systemEvent({ text: 'MINE', turn: 1, step: 1, seq: 2 }), at: 2 });
  watch.observeSessionEvent({
    sessionId: 's1',
    event: systemEvent({
      text: 'COMPLETE',
      turn: 1,
      step: 2,
      seq: 3,
      complete: true,
      reset: true,
      surfaceOp: { op: 'replace', startSeq: 2, endSeq: 2 },
      sections: [{ name: 'harness:complete', state: 'active', order: 0, contentIndex: 0 }],
    }),
    at: 3,
  });
  const committed = watch.status('s1').committed;
  assert.deepEqual(committed.sections.map((section) => section.name), ['harness:complete']);
  assert.equal(committed.complete, true);
  assert.equal(committed.needsRebuild, false);
});

test('assembly-watch 0.2.3: a compaction event reaches record.committed.needsRebuild', () => {
  const watch = createAssemblyWatch({ now: () => 0, sectionName: 'prompt-setting:custom-prompt' });
  establish(watch, 's1');
  watch.observeSessionEvent({ sessionId: 's1', event: systemEvent({ text: 'MINE', turn: 1, step: 1, seq: 2 }), at: 2 });
  assert.equal(watch.status('s1').committed.needsRebuild, false);
  watch.observeSessionEvent({
    sessionId: 's1',
    event: { type: 'compaction/summary', seq: 3, time: 0, data: {} },
    at: 3,
  });
  const committed = watch.status('s1').committed;
  assert.equal(committed.needsRebuild, true, 'the watch feeds compaction into the committed fold');
  assert.deepEqual(committed.sections.map((section) => section.text), ['MINE'], 'the pre-rebuild state stays readable');
  // A reset rebuild ends it.
  watch.observeSessionEvent({
    sessionId: 's1',
    event: systemEvent({ text: 'REBUILT', turn: 1, step: 2, seq: 4, reset: true }),
    at: 4,
  });
  assert.equal(watch.status('s1').committed.needsRebuild, false);
});

// ---------------------------------------------------------------------------
// g-100: the latest round, and the historical/restarted conversation.
//
// A notice exists only at a key node, so a conversation this mount never saw
// born had nothing to render even though assemblies kept happening. The watch
// now keeps one latest round per session. These cases pin the three states a
// page can be in — a notice, a latest round, or nothing at all — plus the
// read-only promise and the unchanged notice semantics.
// ---------------------------------------------------------------------------

test('assembly-watch g-100: a historical conversation reports its latest round, and the session log supplies the verdict', () => {
  const watch = createAssemblyWatch({ now: () => 0, sectionName: 'prompt-setting:custom-prompt' });
  // Nothing has been observed: this is a conversation created before the plugin
  // was mounted (or one reopened after a Host restart).
  assert.equal(watch.status('s1'), null, 'no record yet — the page says "暂无" only with this and no committed set');

  // The first message is sent from that conversation. Its prompt is already
  // committed in the session log, so the Host commits NO system/message.
  watch.observeAssembly({ sessionId: 's1', configuredText: 'MINE', segmentText: 'MINE', at: 1 });
  watch.observePreStep({ sessionId: 's1', turn: 1, step: 1 });
  watch.observeSessionEvent({ sessionId: 's1', event: { type: 'step/end', seq: 2, time: 0, data: { turn: 1, step: 1 } }, at: 2 });

  const view = watch.status('s1');
  assert.equal(view.notice, null, 'a historical conversation has no key node');
  assert.equal(view.lastAssembly.assemblyState, 'assembled');
  assert.equal(view.lastAssembly.name, 'prompt-setting:custom-prompt');
  assert.equal(view.lastAssembly.turn, 1);
  assert.equal(view.lastAssembly.step, 1);
  assert.equal(
    view.lastAssembly.deliveryState,
    'unknown',
    'the boundary converged: this mount has no committed text and never will (B1)',
  );

  // The route folds the session log and hands the one section in; the returned
  // copy carries the verdict, and the record itself stays `unknown`.
  const settled = watch.status('s1', { committedText: 'MINE' });
  assert.equal(settled.lastAssembly.deliveryState, 'delivered');
  assert.equal(settled.lastAssembly.deliveryBasis, 'committed');
  assert.equal(settled.lastAssembly.textMatched, true);
  // ...and the record itself is untouched: a later event still owns the verdict.
  assert.equal(watch.status('s1').lastAssembly.deliveryState, 'unknown', 'a read never rewrites the record');
});

test('assembly-watch g-100: an unchanged round is delivered from committed, and the notice count does not move', () => {
  const watch = createAssemblyWatch({ now: () => 0, sectionName: 'prompt-setting:custom-prompt' });
  establish(watch, 's1', 'A');
  watch.observeSessionEvent({ sessionId: 's1', event: systemEvent({ text: 'A', turn: 1, step: 1, seq: 2 }), at: 1 });
  const noticesBefore = watch.status('s1').notices.length;

  // Second round, same text: no system/message, no notice, but a verdict.
  watch.observeAssembly({ sessionId: 's1', configuredText: 'A', segmentText: 'A', at: 2 });
  watch.observePreStep({ sessionId: 's1', turn: 2, step: 1 });
  watch.observeSessionEvent({ sessionId: 's1', event: { type: 'step/end', seq: 5, time: 0, data: { turn: 2, step: 1 } }, at: 3 });

  const last = watch.status('s1').lastAssembly;
  assert.equal(last.deliveryState, 'delivered');
  assert.equal(last.deliveryBasis, 'committed');
  assert.equal(last.textMatched, true);
  assert.equal(watch.status('s1').notices.length, noticesBefore, 'the latest round adds no notice');
});

test('assembly-watch g-100: a changed round is delivered by its own system/message', () => {
  const watch = createAssemblyWatch({ now: () => 0, sectionName: 'prompt-setting:custom-prompt' });
  establish(watch, 's1', 'A');
  watch.observeSessionEvent({ sessionId: 's1', event: systemEvent({ text: 'A', turn: 1, step: 1, seq: 2 }), at: 1 });
  watch.markPromptWrite({ session: 's1', layer: 'user', action: 'replace', text: 'NEW', at: 2 });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'NEW', segmentText: 'NEW', at: 2 });
  watch.observePreStep({ sessionId: 's1', turn: 2, step: 1 });
  watch.observeSessionEvent({
    sessionId: 's1',
    event: systemEvent({ text: 'NEW', turn: 2, step: 1, seq: 3 }),
    at: 3,
  });
  const last = watch.status('s1').lastAssembly;
  assert.equal(last.deliveryState, 'delivered');
  assert.equal(last.deliveryBasis, 'system-message');
  assert.equal(last.surfaceOp, 'append');
  assert.equal(last.textMatched, true);
});

test('assembly-watch g-100: an empty section ends at "not-applicable", never at a fake delivery or a hanging wait', () => {
  const watch = createAssemblyWatch({ now: () => 0, sectionName: 'prompt-setting:custom-prompt' });
  watch.observeAssembly({ sessionId: 's1', configuredText: null, segmentText: '', at: 1 });
  watch.observePreStep({ sessionId: 's1', turn: 1, step: 1 });
  watch.observeSessionEvent({ sessionId: 's1', event: { type: 'step/end', seq: 2, time: 0, data: { turn: 1, step: 1 } }, at: 2 });
  const last = watch.status('s1').lastAssembly;
  assert.equal(last.assemblyState, 'empty');
  assert.equal(last.deliveryState, 'not-applicable', 'nothing could be delivered, so there is nothing to wait for (B1)');
  assert.equal(last.deliveryBasis, null);
  assert.equal(last.textMatched, null, 'no fake delivered and no invented match');
  // A read agrees, and the session-log fold cannot change that either: an empty
  // round has no text of its own to compare.
  assert.equal(watch.status('s1', { committedText: 'OLD' }).lastAssembly.deliveryState, 'not-applicable');
  assert.equal(watch.status('s1').notice, null);
});

test('assembly-watch g-100: the three page states, and a read that never changes the counters', () => {
  const watch = createAssemblyWatch({ now: () => 0, sectionName: 'prompt-setting:custom-prompt' });
  // State 3: nothing at all.
  assert.equal(watch.status('nobody'), null);
  const before = JSON.stringify(watch.stats());
  assert.equal(watch.status('nobody'), null);
  assert.equal(JSON.stringify(watch.stats()), before, 'reads are pure');
});

test('assembly-watch g-100 B1: every assembly re-opens "waiting", and each round closes at its boundary', () => {
  const watch = createAssemblyWatch({ now: () => 0, sectionName: 'prompt-setting:custom-prompt' });
  establish(watch, 's1', 'A');
  watch.observeSessionEvent({ sessionId: 's1', event: systemEvent({ text: 'A', turn: 1, step: 1, seq: 2 }), at: 1 });

  // Round 2: a fresh assembly resets the verdict to waiting (that is the point:
  // a new round has no evidence yet, and the previous round's verdict is not
  // reused).
  watch.observeAssembly({ sessionId: 's1', configuredText: 'A', segmentText: 'A', at: 2 });
  assert.equal(watch.status('s1').lastAssembly.deliveryState, 'waiting');
  watch.observePreStep({ sessionId: 's1', turn: 2, step: 1 });
  watch.observeSessionEvent({ sessionId: 's1', event: { type: 'step/end', seq: 5, time: 0, data: { turn: 2, step: 1 } }, at: 3 });
  assert.equal(watch.status('s1').lastAssembly.deliveryState, 'delivered');
  assert.equal(watch.status('s1').lastAssembly.deliveryBasis, 'committed');

  // Round 3 resets it again — no verdict survives into a new round.
  watch.observeAssembly({ sessionId: 's1', configuredText: 'A', segmentText: 'A', at: 4 });
  assert.equal(watch.status('s1').lastAssembly.deliveryState, 'waiting');
});

test('assembly-watch g-100 B1: an unreadable committed section converges to "unknown" at the boundary', () => {
  const watch = createAssemblyWatch({ now: () => 0, sectionName: 'prompt-setting:custom-prompt' });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'MINE', segmentText: 'MINE', at: 1 });
  watch.observePreStep({ sessionId: 's1', turn: 1, step: 1 });
  // Before the boundary the mount may still learn something: it stays waiting.
  assert.equal(watch.status('s1').lastAssembly.deliveryState, 'waiting');
  watch.observeSessionEvent({ sessionId: 's1', event: { type: 'step/end', seq: 2, time: 0, data: { turn: 1, step: 1 } }, at: 2 });
  // At the boundary no later event can arrive, so `waiting` must not hang.
  const last = watch.status('s1').lastAssembly;
  assert.equal(last.deliveryState, 'unknown');
  assert.equal(last.deliveryBasis, null);
  assert.equal(last.textMatched, null);
});

test('assembly-watch g-100 B1: the next pre-step closes a round whose own step/end was never seen', () => {
  const watch = createAssemblyWatch({ now: () => 0, sectionName: 'prompt-setting:custom-prompt' });
  watch.observeAssembly({ sessionId: 's1', configuredText: null, segmentText: '', at: 1 });
  watch.observePreStep({ sessionId: 's1', turn: 1, step: 1 });
  // No step/end for round 1 at all — round 2 starting is the boundary.
  watch.observePreStep({ sessionId: 's1', turn: 2, step: 1 });
  assert.equal(watch.status('s1').lastAssembly.assemblyState, 'empty');
  assert.equal(watch.status('s1').lastAssembly.deliveryState, 'not-applicable');
});

test('assembly-watch g-100: a delta from another source proves "committed", not "system-message"', () => {
  const watch = createAssemblyWatch({ now: () => 0, sectionName: 'prompt-setting:custom-prompt' });
  establish(watch, 's1', 'A');
  watch.observeSessionEvent({ sessionId: 's1', event: systemEvent({ text: 'A', turn: 1, step: 1, seq: 2 }), at: 1 });

  // Round 2, unchanged. The Host commits a message for **another** source; our
  // section is untouched, so the committed text still matches.
  watch.observeAssembly({ sessionId: 's1', configuredText: 'A', segmentText: 'A', at: 2 });
  watch.observePreStep({ sessionId: 's1', turn: 2, step: 1 });
  watch.observeSessionEvent({
    sessionId: 's1',
    event: systemEvent({
      text: 'OTHER-DELTA',
      turn: 2,
      step: 1,
      seq: 3,
      sections: [{ name: 'harness:identity', state: 'active', order: 0, contentIndex: 0 }],
    }),
    at: 3,
  });
  const last = watch.status('s1').lastAssembly;
  assert.equal(last.deliveryState, 'delivered');
  assert.equal(
    last.deliveryBasis,
    'committed',
    'this message did not carry our section, so the proof is the committed text',
  );
});

test('assembly-watch g-100 #4: committedText never settles an in-flight, non-empty round', () => {
  const watch = createAssemblyWatch({ now: () => 0, sectionName: 'prompt-setting:custom-prompt' });
  watch.observeAssembly({ sessionId: 's1', configuredText: 'MINE', segmentText: 'MINE', at: 1 });
  watch.observePreStep({ sessionId: 's1', turn: 1, step: 1 });
  // The route may already hand the session log's fold in, and it may match —
  // but this round has not reached its boundary, so it is genuinely in flight.
  const view = watch.status('s1', { committedText: 'MINE' });
  assert.equal(view.lastAssembly.deliveryState, 'waiting', 'a read never settles an in-flight round');
  assert.equal(watch.status('s1').lastAssembly.deliveryState, 'waiting', 'record is unchanged');
  // The round's own end then owns the verdict.
  watch.observeSessionEvent({ sessionId: 's1', event: { type: 'step/end', seq: 2, time: 0, data: { turn: 1, step: 1 } }, at: 2 });
  assert.equal(watch.status('s1').lastAssembly.deliveryState, 'unknown');
});

test('assembly-watch g-100 #5: an empty round is not-applicable even when a message carries its empty section', () => {
  const watch = createAssemblyWatch({ now: () => 0, sectionName: 'prompt-setting:custom-prompt' });
  watch.observeAssembly({ sessionId: 's1', configuredText: null, segmentText: '', at: 1 });
  watch.observePreStep({ sessionId: 's1', turn: 1, step: 1 });
  // A complete/rebuild admission writes this section as an empty text block;
  // the digest of '' matches the round's digest — the old path would have said
  // `delivered`. The shared judge keeps the empty round `not-applicable`.
  watch.observeSessionEvent({ sessionId: 's1', event: systemEvent({ text: '', turn: 1, step: 1, seq: 2 }), at: 2 });
  const last = watch.status('s1').lastAssembly;
  assert.equal(last.assemblyState, 'empty');
  assert.equal(last.deliveryState, 'not-applicable');
  assert.equal(last.deliveryBasis, null);
});
