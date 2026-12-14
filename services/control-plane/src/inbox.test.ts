import { describe, it, expect } from 'vitest';
import { renderInboxBlock, attributeSignals, filterToExperts, groupByChannel } from './inbox.js';
import type { InboxRow, RosterEntry } from './inbox.js';
import { excerptIsGrounded } from './signals.js';
import type { ExtractedSignal } from './signals.js';

const row = (over: Partial<InboxRow> & { message_id: string }): InboxRow => ({
  channel_id: 'C1',
  channel_name: 'alpha-calls',
  author: 'trader_a',
  posted_at: new Date('2026-11-27T14:30:00Z'),
  content: 'in AAPL 360c 12/19',
  reply_to: null,
  has_attachment: false,
  ...over,
});

const sig = (over: Partial<ExtractedSignal> = {}): ExtractedSignal =>
  ({
    underlying: 'AAPL', view: 'bullish', kind: 'entry', instrument: 'call',
    rationale: 'opening calls', source_excerpt: 'in AAPL 360c 12/19',
    ...over,
  }) as ExtractedSignal;

describe('renderInboxBlock', () => {
  it('keeps message content verbatim so the grounding check can still match', () => {
    const r = row({ message_id: '1', content: 'AAPL 360c 12/19 — target 370, stop 340' });
    const text = renderInboxBlock([r]);
    expect(excerptIsGrounded(text, r.content)).toBe(true);
  });

  it('labels each message with author and time', () => {
    const text = renderInboxBlock([row({ message_id: '1' })]);
    expect(text).toContain('trader_a at 2026-11-27 14:30 UTC');
  });

  it('inlines the parent of a reply', () => {
    const parent = row({ message_id: '1', content: 'watching AAPL 360c here' });
    const child = row({ message_id: '2', content: 'adding here', reply_to: '1' });
    const text = renderInboxBlock([parent, child]);
    expect(text).toContain('replying to trader_a: "watching AAPL 360c here"');
  });

  it('uses context rows as reply parents without extracting them', () => {
    // The parent is a non-expert message that filterToExperts dropped.
    const parent = row({ message_id: '1', author: 'random_member', content: 'what about AAPL 360c?' });
    const child = row({ message_id: '2', content: 'adding here', reply_to: '1' });
    const text = renderInboxBlock([child], [parent]);
    expect(text).toContain('replying to random_member: "what about AAPL 360c?"');
    // The parent's own line is not emitted as an extractable message.
    expect(text).not.toContain('[random_member at');
  });

  it('says so when a reply parent was never captured', () => {
    const text = renderInboxBlock([row({ message_id: '2', content: 'adding here', reply_to: '999' })]);
    expect(text).toContain('original message was not captured');
  });

  it('notes an attachment, since the content may only exist in the image', () => {
    const text = renderInboxBlock([row({ message_id: '1', has_attachment: true })]);
    expect(text).toContain('image or file attached');
  });

  it('handles a missing timestamp', () => {
    expect(renderInboxBlock([row({ message_id: '1', posted_at: null })])).toContain('time unknown');
  });
});

describe('attributeSignals', () => {
  it('maps a signal to the row its excerpt came from', () => {
    const a = row({ message_id: '1', content: 'in AAPL 360c 12/19', author: 'trader_a' });
    const b = row({ message_id: '2', content: 'in TSLA 400p', author: 'trader_b', channel_id: 'C2' });
    const s = sig({ source_excerpt: 'in TSLA 400p', underlying: 'TSLA' });
    const prov = attributeSignals([s], [a, b]);
    expect(prov.get(s)).toMatchObject({ source_message_id: '2', channel_id: 'C2', author: 'trader_b' });
  });

  it('ignores the model\'s author guess in favour of the captured one', () => {
    const r = row({ message_id: '1', author: 'real_trader' });
    const s = sig({ author: 'someone the model invented' });
    expect(attributeSignals([s], [r]).get(s)?.author).toBe('real_trader');
  });

  it('prefers the longer row when one message contains another', () => {
    const short = row({ message_id: '1', content: 'AAPL 360c' });
    const long = row({ message_id: '2', content: 'in AAPL 360c 12/19 target 370', author: 'trader_b' });
    const s = sig({ source_excerpt: 'AAPL 360c' });
    expect(attributeSignals([s], [short, long]).get(s)?.source_message_id).toBe('2');
  });

  it('records no provenance when the excerpt matches nothing', () => {
    const s = sig({ source_excerpt: 'this text appears in no message' });
    expect(attributeSignals([s], [row({ message_id: '1' })]).has(s)).toBe(false);
  });
});

describe('filterToExperts', () => {
  const roster: RosterEntry[] = [{ channel_id: 'C1', author: 'trader_a', active: true }];

  it('keeps everything in a channel with no roster entries', () => {
    const rows = [row({ message_id: '1', channel_id: 'C9', author: 'anyone' })];
    expect(filterToExperts(rows, roster).kept).toHaveLength(1);
  });

  it('keeps only the listed author once a channel is configured', () => {
    const rows = [
      row({ message_id: '1', author: 'trader_a' }),
      row({ message_id: '2', author: 'random_member' }),
    ];
    const { kept, dropped } = filterToExperts(rows, roster);
    expect(kept.map((r) => r.message_id)).toEqual(['1']);
    expect(dropped.map((r) => r.message_id)).toEqual(['2']);
  });

  it('matches authors despite case and punctuation drift', () => {
    const rows = [row({ message_id: '1', author: 'Trader_A' }), row({ message_id: '2', author: 'trader a' })];
    expect(filterToExperts(rows, roster).kept).toHaveLength(2);
  });

  it('treats an inactive entry as a removal, not an absence', () => {
    const rows = [row({ message_id: '1', author: 'trader_a' })];
    const off: RosterEntry[] = [{ channel_id: 'C1', author: 'trader_a', active: false }];
    expect(filterToExperts(rows, off).kept).toHaveLength(0);
  });

  it('drops a message with no author from a configured channel', () => {
    expect(filterToExperts([row({ message_id: '1', author: null })], roster).kept).toHaveLength(0);
  });
});

describe('groupByChannel', () => {
  it('splits by channel and orders oldest first so replies follow their parent', () => {
    const rows = [
      row({ message_id: '2', posted_at: new Date('2026-11-27T15:00:00Z') }),
      row({ message_id: '1', posted_at: new Date('2026-11-27T14:00:00Z') }),
      row({ message_id: '3', channel_id: 'C2' }),
    ];
    const g = groupByChannel(rows);
    expect([...g.keys()].sort()).toEqual(['C1', 'C2']);
    expect(g.get('C1')!.map((r) => r.message_id)).toEqual(['1', '2']);
  });

  it('falls back to message id order when timestamps are missing', () => {
    const rows = [row({ message_id: '2', posted_at: null }), row({ message_id: '1', posted_at: null })];
    expect(groupByChannel(rows).get('C1')!.map((r) => r.message_id)).toEqual(['1', '2']);
  });
});
