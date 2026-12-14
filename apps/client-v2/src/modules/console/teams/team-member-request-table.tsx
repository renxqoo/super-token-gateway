'use client';

import { Badge } from '../../../components/ui/badge';
import { LocalTime } from '../../../components/ui/local-time';
import { Table } from '../../../components/ui/table';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { memberRequestOutcomes, type MemberRequest } from './team-member-activity';
import { TeamCredit } from './team-ui';

const badgeColors = {
  completed: 'bg-success-surface text-success',
  pending: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  unsuccessful: 'bg-rose-500/15 text-rose-700 dark:text-rose-400',
};

export function TeamMemberRequestTable({ requests }: { requests: readonly MemberRequest[] }) {
  const t = useTranslations('teams');
  const core = useTranslations('analytics.core');
  const number = new Intl.NumberFormat(useLocale());
  const stateLabels = {
    reserved: core('states.reserved'),
    dispatched: t('memberActivity.pending'),
    succeeded: core('states.completed'),
    settled: core('billingStates.settled'),
    rejected: core('states.rejected'),
    released: core('billingStates.released'),
  } satisfies Record<MemberRequest['state'], string>;
  const columns = [
    core('date'),
    core('model'),
    t('status'),
    t('charged'),
    t('inputTokens'),
    t('outputTokens'),
    core('requestId'),
  ];
  const quantity = (value: string | null) => (value === null ? '-' : number.format(BigInt(value)));
  return (
    <Table className="tabular-nums">
      <thead>
        <tr>
          {columns.map((column) => (
            <th key={column} scope="col">
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {requests.map((request) => (
          <tr key={request.request_id}>
            <td>
              <LocalTime timestamp={request.created_at} precision="minute" />
            </td>
            <td className="font-medium text-foreground">
              <bdi>{request.model ?? t('memberActivity.modelUnknown')}</bdi>
            </td>
            <td>
              <Badge className={badgeColors[memberRequestOutcomes[request.state]]}>
                {stateLabels[request.state]}
              </Badge>
            </td>
            <td>
              {request.charged_quota === null ? '-' : <TeamCredit value={request.charged_quota} />}
            </td>
            <td>{quantity(request.input_tokens)}</td>
            <td>{quantity(request.output_tokens)}</td>
            <td>
              <bdi className="font-mono text-xs">{request.request_id}</bdi>
            </td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
