/**
 * The committed system-prompt view for DSH 0.2.3+.
 *
 * 0.2.3 changed `system/message` from "one whole prompt per turn" to **per-source
 * deltas** (`SystemMessage.source.sections[]` + `contentIndex` / `noticeIndex`).
 * A step whose prompt did not change commits **no** message at all, and a
 * retry/compaction rebuild replaces the head. "What the model actually has in
 * its instructions" is therefore a fold over the session's system messages, not
 * the text of the newest one.
 *
 * This module is that fold, and it is deliberately pure: no `fs`, no `ctx`, no
 * clock. It mirrors `@deepseek-ai/dsh-system-prompt`'s `sectionAdmissions`
 * projection (`src/projection.ts`) rule for rule, so the snapshot's `committed`
 * view and the plugin's delivery verdict describe the same state the service
 * itself derives:
 *   - `source.sections === undefined` ⇒ legacy whole-prompt message: the
 *     committed state is dropped and a rebuild is pending;
 *   - `source.reset` clears the previous set before applying;
 *   - a `state: 'retired'` record removes that name;
 *   - an `active` record stores `{name, order, text}` where `text` is the block
 *     at `contentIndex` (an empty text block is still a block);
 *   - `complete` reflects the message's `source.complete`.
 *
 * `messages[]` is the panel's cumulative list: one entry per system message with
 * its seq/turn/step, surface operation, reset/complete flags, every
 * `source.sections[]` record and the notice texts its indices point at. The
 * user's prompts are shown here on purpose — the prompt-injection panel is a
 * local, read-only view for the person who wrote them, not a notice sent to a
 * third party.
 *
 * @module dsh-prompt-setting/core/committed
 */

/** The maximum number of system messages one fold retains for the panel. */
export const COMMITTED_MESSAGE_LIMIT = 40;

/**
 * The text of one content block.
 * @param block - one entry of a message's `content` array.
 * @returns its text, or `''` when it carries none.
 */
export function blockTextOf(block) {
  if (typeof block === 'string') return block;
  if (block !== null && typeof block === 'object' && typeof block.text === 'string') return block.text;
  return '';
}

/**
 * The text at one content index, or `''` when the index is unusable.
 * @param content - the message's `content` array.
 * @param index - the block index (0-based).
 * @returns the block's text.
 */
function textAt(content, index) {
  if (!Number.isInteger(index) || index < 0) return '';
  return blockTextOf(content[index]);
}

/**
 * One `source.sections[]` record, normalized for the panel.
 * @param record - the message's source record.
 * @param content - the message's `content` array.
 * @returns `{name, state, order, contentIndex, noticeIndex, text, notices}`.
 */
function describeSection(record, content) {
  const retired = record?.state === 'retired';
  const noticeIndex = Array.isArray(record?.noticeIndex) ? record.noticeIndex : [];
  return {
    name: typeof record?.name === 'string' ? record.name : '',
    state: retired ? 'retired' : 'active',
    order: retired || !Number.isFinite(record?.order) ? null : record.order,
    contentIndex: retired || !Number.isInteger(record?.contentIndex) ? null : record.contentIndex,
    noticeIndex: noticeIndex.filter((index) => Number.isInteger(index)),
    text: retired ? null : textAt(content, record?.contentIndex),
    notices: noticeIndex.filter((index) => Number.isInteger(index)).map((index) => textAt(content, index)),
  };
}

/**
 * The surface operation of one event, in the same two words the page shows.
 * @param event - a session event.
 * @returns `'append'`, `'replace'` or null.
 */
export function surfaceOperationOf(event) {
  const op = event?.surfaceOp;
  if (op === 'append') return 'append';
  if (op !== null && typeof op === 'object' && op.op === 'replace') return 'replace';
  return null;
}

/**
 * Fold a session's system messages into the committed section set and the
 * panel's cumulative message list.
 *
 * Accepts either raw session events (`{type, seq, surfaceOp, data}`), or the
 * `{seq, event}` wrappers the snapshot route builds from `systemNodes()`. Both
 * shapes are common in tests and in the host adapter, so the fold normalizes
 * them instead of forcing every caller to.
 * @param entries - session events, or `{seq, event}` wrappers.
 * @param options.messageLimit - retained panel messages (defaults to
 *   {@link COMMITTED_MESSAGE_LIMIT}).
 * @returns `{sections, complete, needsRebuild, messages}`.
 */
export function foldSystemMessages(entries, options = {}) {
  const limit =
    Number.isSafeInteger(options.messageLimit) && options.messageLimit > 0
      ? options.messageLimit
      : COMMITTED_MESSAGE_LIMIT;
  const sections = new Map();
  const messages = [];
  let complete = false;
  let needsRebuild = false;
  const list = Array.isArray(entries) ? entries : [];
  for (const entry of list) {
    const event = entry !== null && typeof entry === 'object' && entry.event !== undefined ? entry.event : entry;
    if (event === null || typeof event !== 'object' || event.type !== 'system/message') continue;
    const seq = Number.isFinite(entry?.seq) ? entry.seq : Number.isFinite(event?.seq) ? event.seq : null;
    const message = event?.data?.message;
    const content = Array.isArray(message?.content) ? message.content : [];
    const source = message?.source;
    const described = {
      seq,
      turn: Number.isFinite(event?.data?.turn) ? event.data.turn : null,
      step: Number.isFinite(event?.data?.step) ? event.data.step : null,
      surfaceOp: surfaceOperationOf(event),
      reset: source?.reset === true,
      complete: source?.complete === true,
      sections: [],
    };
    if (source?.sections === undefined) {
      // A legacy whole-prompt message (or a producer that did not declare the
      // admission). The service drops the committed set and rebuilds; we say the
      // same, and keep the message visible so the panel can name it.
      sections.clear();
      complete = false;
      needsRebuild = true;
      messages.push({ ...described, text: content.map(blockTextOf).join('') });
    } else {
      const records = Array.isArray(source.sections) ? source.sections : [];
      if (source.reset === true) sections.clear();
      described.sections = records.map((record) => describeSection(record, content));
      for (const record of described.sections) {
        if (record.state === 'retired') {
          sections.delete(record.name);
        } else if (record.name.length > 0 && Number.isFinite(record.order)) {
          sections.set(record.name, { name: record.name, order: record.order, text: record.text ?? '' });
        }
      }
      complete = source.complete === true;
      if (source.reset === true) needsRebuild = false;
      messages.push({ ...described, text: content.map(blockTextOf).join('') });
    }
    if (messages.length > limit) messages.splice(0, messages.length - limit);
  }
  return {
    sections: [...sections.values()].sort((a, b) => a.order - b.order),
    complete,
    needsRebuild,
    messages,
  };
}

/**
 * The committed text of one section, or null when it is not committed.
 * @param folded - a {@link foldSystemMessages} result.
 * @param name - the section name.
 * @returns the text, or null.
 */
export function committedTextOf(folded, name) {
  const section = (Array.isArray(folded?.sections) ? folded.sections : []).find((entry) => entry?.name === name);
  return section === undefined ? null : section.text;
}

/**
 * FNV-1a 32 over a string, as 8 lowercase hex digits.
 *
 * The same digest the assembly watch uses for its notices (kept here so the
 * fold does not import the watch and the watch does not import a second copy).
 * @param text - the text to digest.
 * @returns 8 hex digits, or `'empty'` for an empty/absent text.
 */
export function textDigest(text) {
  const value = typeof text === 'string' ? text : '';
  if (value.length === 0) return 'empty';
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
