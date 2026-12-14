import { excerptIsGrounded, sanitizeShort } from './signals.js';
import type { ExtractedSignal } from './signals.js';

/** A raw captured Discord message awaiting extraction. Mirrors `signal_inbox`. */
export interface InboxRow {
  message_id: string;
  channel_id: string;
  channel_name: string | null;
  author: string | null;
  posted_at: Date | string | null;
  content: string;
  reply_to: string | null;
  has_attachment: boolean;
}

/** Where a stored signal came from — taken from the captured row, never from the model. */
export interface SignalProvenance {
  channel_id: string;
  channel_name: string | null;
  source_message_id: string;
  author: string | null;
  posted_at: Date | null;
}

const ts = (v: Date | string | null): Date | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * Render captured rows into the plain text the extractor reads.
 *
 * Two constraints shape this. The message body must appear VERBATIM, because the extractor's
 * `source_excerpt` is checked against this text and a signal whose quote cannot be found is
 * discarded. And a reply needs its parent inline, because "adding here" or "same setup, 390"
 * carries no ticker on its own — without the parent those messages are unextractable.
 */
export function renderInboxBlock(
  rows: ReadonlyArray<InboxRow>,
  /**
   * Rows usable as reply context but not themselves extracted — typically the non-expert messages
   * `filterToExperts` dropped. An expert's "adding here" is meaningless without the message it
   * answers, even when that message came from someone whose posts we ignore.
   */
  context: ReadonlyArray<InboxRow> = rows,
): string {
  const byId = new Map([...context, ...rows].map((r) => [r.message_id, r]));
  const lines: string[] = [];

  for (const r of rows) {
    const when = ts(r.posted_at);
    const head = [
      r.author ? sanitizeShort(r.author, 40) : 'unknown',
      when ? when.toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : 'time unknown',
    ].join(' at ');

    const parent = r.reply_to ? byId.get(r.reply_to) : undefined;
    if (parent) {
      // Quoted, not merged: the child's own text stays contiguous and verbatim below.
      lines.push(`[${head}] (replying to ${parent.author ?? 'unknown'}: "${parent.content.slice(0, 200)}")`);
    } else if (r.reply_to) {
      lines.push(`[${head}] (a reply; the original message was not captured)`);
    } else {
      lines.push(`[${head}]`);
    }
    lines.push(r.content);
    if (r.has_attachment) lines.push('(this message also had an image or file attached, not available here)');
    lines.push('');
  }
  return lines.join('\n').trim();
}

/**
 * Match each extracted signal back to the row it came from, by locating its verbatim excerpt.
 *
 * This is what makes per-trader attribution trustworthy: channel, author and timestamp come from
 * the captured message, so the model cannot misattribute a call to the wrong trader even if it
 * guesses an author name. A signal whose excerpt matches no row is still stored, with no
 * provenance — it is grounded in the batch as a whole, just not to one message.
 */
export function attributeSignals(
  signals: ReadonlyArray<ExtractedSignal>,
  rows: ReadonlyArray<InboxRow>,
): Map<ExtractedSignal, SignalProvenance> {
  const out = new Map<ExtractedSignal, SignalProvenance>();
  for (const s of signals) {
    // Longest content first: if a short message is a substring of a longer one, the longer
    // (more specific) message is the better attribution.
    const candidates = [...rows].sort((a, b) => b.content.length - a.content.length);
    const hit = candidates.find((r) => excerptIsGrounded(r.content, s.source_excerpt));
    if (!hit) continue;
    out.set(s, {
      channel_id: hit.channel_id,
      channel_name: hit.channel_name,
      source_message_id: hit.message_id,
      author: hit.author,
      posted_at: ts(hit.posted_at),
    });
  }
  return out;
}

/** One row of `expert_roster`: an author whose messages count as expert output in a channel. */
export interface RosterEntry {
  channel_id: string;
  author: string;
  active: boolean;
}

/** Author names are compared case- and punctuation-insensitively; Discord display names drift. */
const authorKey = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * Keep only messages posted by a configured expert.
 *
 * A channel with no roster entries at all is treated as all-expert, so capture works before the
 * roster is filled in; once any entry exists for a channel, that channel is a strict allowlist and
 * everyone else's replies are dropped. An inactive entry is a removal, not an absence: a channel
 * whose only entries are inactive admits nobody.
 */
export function filterToExperts(
  rows: ReadonlyArray<InboxRow>,
  roster: ReadonlyArray<RosterEntry>,
): { kept: InboxRow[]; dropped: InboxRow[] } {
  const configured = new Set(roster.map((r) => r.channel_id));
  const allowed = new Set(roster.filter((r) => r.active).map((r) => `${r.channel_id}\u0000${authorKey(r.author)}`));

  const kept: InboxRow[] = [];
  const dropped: InboxRow[] = [];
  for (const row of rows) {
    if (!configured.has(row.channel_id)) {
      kept.push(row); // channel not configured yet — accept everything in it
    } else if (row.author && allowed.has(`${row.channel_id}\u0000${authorKey(row.author)}`)) {
      kept.push(row);
    } else {
      dropped.push(row); // a non-expert reply, or a message with no author
    }
  }
  return { kept, dropped };
}

/** Group rows by channel so each extractor call sees one trader's stream, not a mixed firehose. */
export function groupByChannel(rows: ReadonlyArray<InboxRow>): Map<string, InboxRow[]> {
  const out = new Map<string, InboxRow[]>();
  for (const r of rows) {
    const list = out.get(r.channel_id);
    if (list) list.push(r);
    else out.set(r.channel_id, [r]);
  }
  // Oldest first within a channel, so a reply follows the message it answers.
  for (const list of out.values()) {
    list.sort((a, b) => {
      const ta = ts(a.posted_at)?.getTime() ?? 0;
      const tb = ts(b.posted_at)?.getTime() ?? 0;
      return ta - tb || (a.message_id < b.message_id ? -1 : 1);
    });
  }
  return out;
}
