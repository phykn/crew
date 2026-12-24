import type { CrewMember } from '../../backend/domain/crew';
import type { call } from '../api';
import { duration } from '../time';
import { modelLabel } from '../locale';
import { lang, t } from '../lang';

// What one member spent on one model in the session
export type Spent = Awaited<ReturnType<typeof call<'usage.list'>>>[number];

const sum = (usage: Spent[], of: 'runs' | 'seconds' | 'inputTokens' | 'outputTokens' | 'costUsd') =>
  usage.reduce((n, u) => n + u[of], 0);
const count = (n: number) => n.toLocaleString(lang());
// Input runs to millions, so tokens are rounded to a few digits, whole on pointing at them
const tokens = (n: number) => (
  <span title={count(n)}>{n.toLocaleString(lang(), { notation: 'compact', maximumFractionDigits: 1 })}</span>
);
// A run that reported no cost, such as one on OpenCode, has none to show rather than a cost of zero
const dollars = (n: number) => (n > 0 ? `$${n.toLocaleString(lang(), DIGITS)}` : '–');
const DIGITS = { minimumFractionDigits: 3, maximumFractionDigits: 3 };

// The session's runs, time, and cost in one line
export function UsageTotal({ usage }: { usage: Spent[] }) {
  const cost = sum(usage, 'costUsd');
  return (
    <>
      <span>{t('log.runs', { n: count(sum(usage, 'runs')) })}</span>
      <span>{duration(sum(usage, 'seconds'))}</span>
      {cost > 0 && <span>{dollars(cost)}</span>}
    </>
  );
}

// The same by member and model, whoever spent most first, with the total under it
export function Usage({ usage, members }: { usage: Spent[]; members: CrewMember[] }) {
  const priced = sum(usage, 'costUsd') > 0;
  const mine = new Map<number, Spent[]>();
  for (const u of usage) mine.set(u.memberId, [...(mine.get(u.memberId) ?? []), u]);
  const groups = [...mine.values()].sort((a, b) => sum(b, 'costUsd') - sum(a, 'costUsd'));
  const cells = (of: Spent[]) => (
    <>
      <td>{count(sum(of, 'runs'))}</td>
      <td>{duration(sum(of, 'seconds'))}</td>
      <td>{tokens(sum(of, 'inputTokens'))}</td>
      <td>{tokens(sum(of, 'outputTokens'))}</td>
      {priced && <td>{dollars(sum(of, 'costUsd'))}</td>}
    </>
  );
  return (
    <div className="usage">
      <table aria-label={t('log.usage')}>
        <thead>
          <tr>
            <th>{t('log.role')}</th>
            <th>{t('log.count')}</th>
            <th>{t('log.time')}</th>
            <th>{t('log.tokensIn')}</th>
            <th>{t('log.tokensOut')}</th>
            {priced && <th>{t('log.cost')}</th>}
          </tr>
        </thead>
        <tbody>
          {groups.flat().map((u) => (
            <tr key={`${u.memberId}-${u.model}`}>
              <td>
                {members.find((m) => m.id === u.memberId)?.role ?? u.role}{' '}
                <span className="muted">{modelLabel(u.model)}</span>
              </td>
              {cells([u])}
            </tr>
          ))}
        </tbody>
        {usage.length > 1 && (
          <tfoot>
            <tr>
              <th>{t('log.total')}</th>
              {cells(usage)}
            </tr>
          </tfoot>
        )}
      </table>
      {priced && <p className="usage-note">{t('log.costNote')}</p>}
    </div>
  );
}
