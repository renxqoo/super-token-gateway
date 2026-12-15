import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import type { PublicRichTextNode } from './public-rich-text';

type TableNode = Extract<PublicRichTextNode, { type: 'table' }>;
type TableRowNode = Extract<PublicRichTextNode, { type: 'tableRow' }>;
type TableCellNode = Extract<PublicRichTextNode, { type: 'tableCell' }>;

function isTableRow(node: PublicRichTextNode): node is TableRowNode {
  return node.type === 'tableRow';
}

function isTableCell(node: PublicRichTextNode): node is TableCellNode {
  return node.type === 'tableCell';
}

function isHeaderRow(row: TableRowNode): boolean {
  const cells = row.children.filter(isTableCell);
  return cells.length > 0 && cells.every((cell) => cell.header === true);
}

function renderRow(
  row: TableRowNode,
  rowPath: string,
  options: { inHead: boolean; renderChild: (node: PublicRichTextNode, path: string) => ReactNode },
) {
  const cells = row.children.filter(isTableCell);
  return (
    <tr
      key={rowPath}
      className={cn(
        'border-b border-divider last:border-b-0',
        !options.inHead && 'transition-colors hover:bg-surface-low/40',
      )}
    >
      {cells.map((cell, cellIndex) => {
        const cellPath = `${rowPath}.${cellIndex}`;
        const Tag = cell.header === true ? 'th' : 'td';
        return (
          <Tag
            key={cellPath}
            scope={cell.header === true && options.inHead ? 'col' : undefined}
            colSpan={cell.colSpan}
            rowSpan={cell.rowSpan}
            className={cn(
              'min-w-24 px-4 text-start align-top first:ps-0 last:pe-0 [&>p]:my-0 [&>p+p]:mt-2',
              cell.header === true
                ? 'font-mono-tabular py-3.5 text-[11px] font-semibold tracking-wider text-on-surface-variant uppercase'
                : 'py-4 text-sm text-on-surface-variant first:font-semibold first:text-foreground',
            )}
          >
            {cell.children.map((child, childIndex) =>
              options.renderChild(child, `${cellPath}.${childIndex}`),
            )}
          </Tag>
        );
      })}
    </tr>
  );
}

export function renderRichTextTable(
  node: TableNode,
  path: string,
  renderChild: (child: PublicRichTextNode, childPath: string) => ReactNode,
): ReactNode {
  const rows = node.children.filter(isTableRow);
  if (rows.length === 0) return null;
  let headCount = 0;
  for (const row of rows) {
    if (!isHeaderRow(row)) break;
    headCount += 1;
  }
  const headRows = rows.slice(0, headCount);
  const bodyRows = rows.slice(headCount);
  return (
    <div key={path} className="my-6 max-w-full overflow-x-auto">
      <table className="w-full border-collapse text-left text-sm leading-6">
        {headRows.length > 0 ? (
          <thead className="border-b border-divider">
            {headRows.map((row, index) =>
              renderRow(row, `${path}.${index}`, { inHead: true, renderChild }),
            )}
          </thead>
        ) : null}
        {bodyRows.length > 0 ? (
          <tbody className="divide-y divide-divider">
            {bodyRows.map((row, index) =>
              renderRow(row, `${path}.${headCount + index}`, { inHead: false, renderChild }),
            )}
          </tbody>
        ) : null}
      </table>
    </div>
  );
}
