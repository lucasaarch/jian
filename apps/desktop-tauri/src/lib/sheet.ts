/** The most cells that are looked at: a sheet larger than this is for a program of its own. */
const MAX_CELLS = 200_000;
/** Formulas that refer to one another deeper than this are taken to go round. */
const MAX_DEPTH = 200;

/** The rows of a CSV, each cell as it was written. */
export function rowsOf(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let cells = 0;
  const endCell = () => {
    row.push(cell);
    cell = '';
    cells += 1;
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
  };
  for (let at = 0; at < csv.length && cells < MAX_CELLS; at += 1) {
    const char = csv[at];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (csv[at + 1] === '"') {
        cell += '"';
        at += 1;
      } else quoted = false;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === ',') endCell();
    else if (char === '\n') endRow();
    else if (char !== '\r') cell += char;
  }
  if (cell !== '' || row.length > 0) endRow();
  return rows;
}

/** The letters of a column: A, B, …, Z, AA. */
export function columnName(index: number): string {
  let name = '';
  for (let left = index + 1; left > 0; left = Math.floor((left - 1) / 26))
    name = String.fromCharCode(65 + ((left - 1) % 26)) + name;
  return name;
}

type Value = number | string | boolean;

/** What a cell shows when it has nothing to show. */
class Fault extends Error {}

const REF = /^\$?([A-Z]{1,3})\$?(\d{1,7})/;
const columnAt = (letters: string) =>
  [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;

function number(value: Value): number {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === '') return 0;
  const read = typeof value === 'number' ? value : asNumber(value);
  if (read === null) throw new Fault('#VALUE!');
  return read;
}

/** A number as it is written in a table: with its thousands parted, a percent or a currency. */
function asNumber(text: string): number | null {
  const plain = text
    .trim()
    .replace(/^([-+]?)\s*[$€£]\s*/, '$1')
    .replace(/,(?=\d{3}(\D|$))/g, '');
  const percent = plain.endsWith('%');
  const digits = percent ? plain.slice(0, -1) : plain;
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(digits)) return null;
  return percent ? Number(digits) / 100 : Number(digits);
}

const numbers = (values: Value[]) =>
  values.flatMap((value) => {
    const read = typeof value === 'number' ? value : asNumber(String(value));
    return read === null ? [] : [read];
  });
const sum = (values: Value[]) => numbers(values).reduce((all, one) => all + one, 0);
const text = (value: Value) =>
  typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : String(value);

const functions: Record<string, (args: Value[]) => Value> = {
  SUM: sum,
  AVERAGE: (args) => {
    const all = numbers(args);
    if (all.length === 0) throw new Fault('#DIV/0!');
    return sum(all) / all.length;
  },
  MIN: (args) =>
    numbers(args).reduce((least, one) => Math.min(least, one), Number.POSITIVE_INFINITY),
  MAX: (args) => numbers(args).reduce((most, one) => Math.max(most, one), Number.NEGATIVE_INFINITY),
  COUNT: (args) => numbers(args).length,
  COUNTA: (args) => args.filter((value) => value !== '').length,
  PRODUCT: (args) => numbers(args).reduce((all, one) => all * one, 1),
  ABS: ([value = 0]) => Math.abs(number(value)),
  SQRT: ([value = 0]) => Math.sqrt(number(value)),
  ROUND: ([value = 0, places = 0]) => {
    const by = 10 ** number(places);
    return Math.round((number(value) + Number.EPSILON) * by) / by;
  },
  MOD: ([value = 0, by = 0]) => {
    if (number(by) === 0) throw new Fault('#DIV/0!');
    return number(value) - number(by) * Math.floor(number(value) / number(by));
  },
  AND: (args) => args.every((value) => number(value) !== 0),
  OR: (args) => args.some((value) => number(value) !== 0),
  NOT: ([value = 0]) => number(value) === 0,
  CONCAT: (args) => args.map(text).join(''),
  CONCATENATE: (args) => args.map(text).join(''),
  UPPER: ([value = '']) => text(value).toUpperCase(),
  LOWER: ([value = '']) => text(value).toLowerCase(),
  LEN: ([value = '']) => text(value).length,
};

/** Reads one formula, with nothing of it run but what is here. */
class Formula {
  private at = 0;
  constructor(
    private readonly code: string,
    private readonly cell: (row: number, column: number) => Value,
  ) {}

  value(): Value {
    const value = this.compared();
    this.space();
    if (this.at < this.code.length) throw new Fault('#ERROR!');
    return value;
  }

  private space() {
    while (this.code[this.at] === ' ') this.at += 1;
  }

  private takes(...signs: string[]): string | null {
    this.space();
    const sign = signs.find((one) => this.code.startsWith(one, this.at));
    if (sign) this.at += sign.length;
    return sign ?? null;
  }

  private compared(): Value {
    let left = this.joined();
    for (let sign = this.sign(); sign; sign = this.sign()) {
      const right = this.joined();
      const both = [left, right].map((value) =>
        typeof value === 'string' ? (asNumber(value) ?? value.toLowerCase()) : value,
      );
      const [a = '', b = ''] = both;
      left =
        sign === '='
          ? a === b
          : sign === '<>'
            ? a !== b
            : sign === '<='
              ? a <= b
              : sign === '>='
                ? a >= b
                : sign === '<'
                  ? a < b
                  : a > b;
    }
    return left;
  }
  private sign = () => this.takes('<>', '<=', '>=', '=', '<', '>');

  private joined(): Value {
    let left = this.added();
    while (this.takes('&')) left = text(left) + text(this.added());
    return left;
  }

  private added(): Value {
    let left = this.multiplied();
    for (let sign = this.takes('+', '-'); sign; sign = this.takes('+', '-')) {
      const right = number(this.multiplied());
      left = sign === '+' ? number(left) + right : number(left) - right;
    }
    return left;
  }

  private multiplied(): Value {
    let left = this.raised();
    for (let sign = this.takes('*', '/'); sign; sign = this.takes('*', '/')) {
      const right = number(this.raised());
      if (sign === '/' && right === 0) throw new Fault('#DIV/0!');
      left = sign === '*' ? number(left) * right : number(left) / right;
    }
    return left;
  }

  private raised(): Value {
    const left = this.signed();
    return this.takes('^') ? number(left) ** number(this.raised()) : left;
  }

  private signed(): Value {
    const sign = this.takes('-', '+');
    if (sign) return sign === '-' ? -number(this.signed()) : number(this.signed());
    let value = this.atom();
    while (this.takes('%')) value = number(value) / 100;
    return value;
  }

  private atom(): Value {
    this.space();
    if (this.takes('(')) {
      const value = this.compared();
      if (!this.takes(')')) throw new Fault('#ERROR!');
      return value;
    }
    const rest = this.code.slice(this.at);
    const quoted = /^"((?:[^"]|"")*)"/.exec(rest);
    if (quoted) {
      this.at += quoted[0].length;
      return (quoted[1] ?? '').replaceAll('""', '"');
    }
    const digits = /^(\d+\.?\d*|\.\d+)(e[-+]?\d+)?/i.exec(rest);
    if (digits) {
      this.at += digits[0].length;
      return Number(digits[0]);
    }
    const name = /^([A-Z]+)\s*\(/i.exec(rest);
    if (name) {
      this.at += name[0].length;
      return this.called((name[1] ?? '').toUpperCase());
    }
    const word = /^(TRUE|FALSE)\b/i.exec(rest);
    if (word) {
      this.at += word[0].length;
      return word[0].toUpperCase() === 'TRUE';
    }
    const [first] = this.cells();
    return first ?? '';
  }

  /** The cells a reference names: one, or all of a range. */
  private cells(): Value[] {
    const from = REF.exec(this.code.slice(this.at).toUpperCase());
    if (!from) throw new Fault('#NAME?');
    this.at += from[0].length;
    const start = { column: columnAt(from[1] ?? ''), row: Number(from[2]) - 1 };
    if (this.code[this.at] !== ':') return [this.cell(start.row, start.column)];
    this.at += 1;
    const to = REF.exec(this.code.slice(this.at).toUpperCase());
    if (!to) throw new Fault('#REF!');
    this.at += to[0].length;
    const end = { column: columnAt(to[1] ?? ''), row: Number(to[2]) - 1 };
    const [top, bottom] = [Math.min(start.row, end.row), Math.max(start.row, end.row)];
    const [left, right] = [Math.min(start.column, end.column), Math.max(start.column, end.column)];
    if ((bottom - top + 1) * (right - left + 1) > MAX_CELLS) throw new Fault('#REF!');
    const values: Value[] = [];
    for (let row = top; row <= bottom; row += 1)
      for (let column = left; column <= right; column += 1) values.push(this.cell(row, column));
    return values;
  }

  private called(name: string): Value {
    if (name === 'IF' || name === 'IFERROR') return this.chosen(name);
    const run = Object.hasOwn(functions, name) ? functions[name] : undefined;
    if (!run) throw new Fault('#NAME?');
    const args: Value[] = [];
    while (!this.takes(')')) {
      this.space();
      const rest = this.code.slice(this.at).toUpperCase();
      if (/^\$?[A-Z]{1,3}\$?\d{1,7}:/.test(rest)) args.push(...this.cells());
      else args.push(this.compared());
      if (!this.takes(',', ';') && this.code[this.at] !== ')') throw new Fault('#ERROR!');
    }
    return run(args);
  }

  /** The one that is not chosen may be at fault: that is what it is asked for. */
  private chosen(name: string): Value {
    const parts: (Value | Fault)[] = [];
    while (!this.takes(')')) {
      const from = this.at;
      try {
        parts.push(this.compared());
      } catch (error) {
        if (!(error instanceof Fault)) throw error;
        parts.push(error);
        this.at = from;
        this.skip();
      }
      if (!this.takes(',', ';') && this.code[this.at] !== ')') throw new Fault('#ERROR!');
    }
    const [first = '', second = '', third = ''] = parts;
    const wrong = first instanceof Fault;
    if (name === 'IF' && wrong) throw first;
    const value =
      name === 'IF' ? (number(first as Value) !== 0 ? second : third) : wrong ? second : first;
    if (value instanceof Fault) throw value;
    return value;
  }

  private skip() {
    let depth = 0;
    let quoted = false;
    for (; this.at < this.code.length; this.at += 1) {
      const char = this.code[this.at] ?? '';
      if (char === '"') quoted = !quoted;
      if (quoted) continue;
      if (char === '(') depth += 1;
      if (depth === 0 && ',;)'.includes(char)) return;
      if (char === ')') depth -= 1;
    }
  }
}

const shown = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });

export interface Cell {
  /** What is seen in it. */
  text: string;
  /** What it is made from, when it is a formula. */
  formula: string | null;
  kind: 'text' | 'number' | 'fault';
}

/** The cells of a sheet, with its formulas worked out. */
export function cellsOf(csv: string): Cell[][] {
  const rows = rowsOf(csv);
  const done = new Map<string, Value | Fault>();
  let depth = 0;
  const at = (row: number, column: number): Value => {
    const written = rows[row]?.[column] ?? '';
    if (!written.startsWith('=')) return written;
    const key = `${row}:${column}`;
    const known = done.get(key);
    if (known instanceof Fault) throw known;
    if (known !== undefined) return known;
    // Until it is known, whoever asks for it again goes round.
    done.set(key, new Fault('#CIRCULAR!'));
    depth += 1;
    try {
      if (depth > MAX_DEPTH) throw new Fault('#CIRCULAR!');
      const value = new Formula(written.slice(1), at).value();
      if (typeof value === 'number' && !Number.isFinite(value)) throw new Fault('#NUM!');
      done.set(key, value);
      return value;
    } catch (error) {
      const fault = error instanceof Fault ? error : new Fault('#ERROR!');
      done.set(key, fault);
      throw fault;
    } finally {
      depth -= 1;
    }
  };
  return rows.map((row, line) =>
    row.map((written, column): Cell => {
      if (!written.startsWith('='))
        return {
          text: written,
          formula: null,
          kind: asNumber(written) === null ? 'text' : 'number',
        };
      try {
        const value = at(line, column);
        return {
          text: typeof value === 'number' ? shown.format(value) : text(value),
          formula: written,
          kind: typeof value === 'number' ? 'number' : 'text',
        };
      } catch (error) {
        return {
          text: error instanceof Fault ? error.message : '#ERROR!',
          formula: written,
          kind: 'fault',
        };
      }
    }),
  );
}
