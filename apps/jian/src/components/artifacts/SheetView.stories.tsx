import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import { cellsOf, columnName, rowsOf } from '../../lib/sheet';
import { SheetView } from './SheetView';

const meta = {
  title: 'Components/Artifacts/Sheet',
  component: SheetView,
  parameters: { layout: 'fullscreen' },
  args: {
    title: 'Costs',
    source:
      'Service,Hours,Price,Total\nEC2,720,0.096,=ROUND(B2*C2;2)\nRDS,720,0.145,"=ROUND(B3*C3,2)"\n"S3, storage",,,23.5\nTotal,,,=SUM(D2:D4)\nShare,,,=D2/D5',
  },
  render: (args) => (
    <div className="h-dvh bg-canvas text-ink">
      <SheetView {...args} />
    </div>
  ),
} satisfies Meta<typeof SheetView>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Costs: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByText('69.12')).toHaveAttribute('title', '=ROUND(B2*C2;2)');
    await expect(canvas.getByText('S3, storage')).toBeVisible();
    await expect(canvas.getByText('197.02')).toBeVisible();
  },
};

/** One cell, worked out of those before it. */
const worked = (formula: string, before = '2,3,x,') =>
  cellsOf(`${before}"${formula.replaceAll('"', '""')}"`)[0]?.at(-1)?.text;

export const Formulas: Story = {
  play: async () => {
    for (const [formula, value] of [
      ['=1+2*3', '7'],
      ['=(1+2)*3', '9'],
      ['=-2^2', '4'],
      ['=2^3^2', '512'],
      ['=50%', '0.5'],
      ['=A1*$B$1', '6'],
      ['=sum(A1:B1)', '5'],
      ['=SUM(A1:C1, 10)', '15'],
      ['=AVERAGE(A1:B1)', '2.5'],
      ['=MAX(A1:B1)-MIN(A1:B1)', '1'],
      ['=COUNT(A1:C1)', '2'],
      ['=COUNTA(A1:C1)', '3'],
      ['=IF(A1<B1,"less","more")', 'less'],
      ['=IF(A1>B1,1/0,"safe")', 'safe'],
      ['=IFERROR(1/0,"none")', 'none'],
      ['=C1&"-"&A1', 'x-2'],
      ['="a ""b"""', 'a "b"'],
      ['=A1=2', 'TRUE'],
      ['=AND(A1=2,B1=3)', 'TRUE'],
      ['=1/0', '#DIV/0!'],
      ['=C1+1', '#VALUE!'],
      ['=NOPE(1)', '#NAME?'],
      ['=constructor(1)', '#NAME?'],
      ['=1+', '#NAME?'],
      ['=(1', '#ERROR!'],
      ['=1 2', '#ERROR!'],
      ['=D1', '#CIRCULAR!'],
    ])
      await expect([formula, worked(formula ?? '')]).toEqual([formula, value]);
    // A round trip through two cells, and one so long that it would never come back.
    await expect(cellsOf('=B1,=A1')[0]?.map(({ text }) => text)).toEqual([
      '#CIRCULAR!',
      '#CIRCULAR!',
    ]);
    const long = cellsOf(Array.from({ length: 5000 }, (_, at) => `=A${at + 2}+1`).join('\n'));
    await expect(long).toHaveLength(5000);
    await expect(cellsOf('=SUM(A1:ZZZ9999999)')[0]?.[0]?.text).toBe('#REF!');
    await expect(cellsOf('"1,200",$5,12%,=SUM(A1:C1)')[0]?.at(-1)?.text).toBe('1,205.12');
  },
};

export const Reading: Story = {
  play: async () => {
    await expect(rowsOf('a,b\r\n"c ""d""","e\nf"\n')).toEqual([
      ['a', 'b'],
      ['c "d"', 'e\nf'],
    ]);
    await expect(rowsOf('')).toEqual([]);
    await expect(rowsOf('a,')).toEqual([['a', '']]);
    await expect([0, 25, 26, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']);
  },
};

/** Larger than a screen is for: what is not shown is said. */
export const Long: Story = {
  args: { source: Array.from({ length: 1400 }, (_, at) => `Row ${at},${at}`).join('\n') },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/The first 1000 of 1400 rows/)).toBeInTheDocument();
  },
};
