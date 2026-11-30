import { useMemo } from 'react';
import { cellsOf, columnName } from '../../lib/sheet';

/** More rows than these are not put on the screen. */
const MAX_ROWS = 1000;

const head =
  'sticky bg-surface px-2 py-1 text-center text-[11px] font-normal text-muted select-none border-glass-edge';

/** A sheet, with its formulas worked out. What one is made from is its title. */
export function SheetView({ source, title }: { source: string; title: string }) {
  const rows = useMemo(() => cellsOf(source), [source]);
  const shown = rows.slice(0, MAX_ROWS);
  const columns = shown.reduce((most, row) => Math.max(most, row.length), 0);
  const letters = Array.from({ length: columns }, (_, at) => columnName(at));

  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: what scrolls is reached by the keyboard.
    <div tabIndex={0} className="size-full overflow-auto overscroll-none bg-canvas">
      <table aria-label={title} className="border-separate border-spacing-0 text-[13px]">
        <thead>
          <tr>
            <th
              aria-label="Row"
              className={`${head} top-0 left-0 z-20 min-w-10 border-r border-b`}
            />
            {letters.map((letter) => (
              <th
                key={letter}
                scope="col"
                className={`${head} top-0 z-10 min-w-24 border-r border-b`}
              >
                {letter}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((row, line) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a row is the place it has.
            <tr key={line}>
              <th scope="row" className={`${head} left-0 z-10 border-r border-b tabular-nums`}>
                {line + 1}
              </th>
              {letters.map((letter, column) => {
                const cell = row[column];
                return (
                  <td
                    key={letter}
                    title={cell?.formula ?? undefined}
                    className={`max-w-96 truncate border-r border-b border-glass-edge px-2 py-1 ${
                      cell?.kind === 'number'
                        ? 'text-right tabular-nums'
                        : cell?.kind === 'fault'
                          ? 'text-bad'
                          : ''
                    }`}
                  >
                    {cell?.text}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > MAX_ROWS ? (
        <p className="p-3 text-xs text-muted">
          The first {MAX_ROWS} of {rows.length} rows. All of them are in the file.
        </p>
      ) : null}
    </div>
  );
}
