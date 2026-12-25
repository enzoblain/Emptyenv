import { styleText } from 'node:util';

/** One thing the demo tried. `expected` and `actual` are compared as text. */
export interface Case {
  title: string;
  expected: string;
  actual: string;
  /** Said after the actual result, in plain words. */
  because?: string | undefined;
  /** Where to check it: a link, or why there is none. */
  evidence: string;
}

export type Print = (line: string) => void;

/** Prints the demo and counts what did not go as expected. */
export class Report {
  readonly #print: Print;
  #afterBlankLine = false;
  #steps = 0;
  #cases = 0;
  #failed: string[] = [];

  constructor(print: Print) {
    this.#print = (line) => {
      this.#afterBlankLine = line === '' || line.endsWith('\n');
      print(line);
    };
  }

  get allAsExpected(): boolean {
    return this.#cases > 0 && this.#failed.length === 0;
  }

  step(title: string): void {
    this.#steps += 1;
    if (!this.#afterBlankLine) this.#print('');
    this.#print(`${styleText('bold', `${this.#steps}. ${title}`)}\n`);
  }

  /** A line of explanation or progress. */
  say(line: string): void {
    this.#print(`  ${line}`);
  }

  case({ title, expected, actual, because, evidence }: Case): void {
    const passed = expected === actual;
    this.#cases += 1;
    if (!passed) this.#failed.push(title);
    this.#print(`  ${passed ? styleText('green', '[ok]  ') : styleText('red', '[FAIL]')} ${title}`);
    this.#print(`         expected  ${expected}`);
    this.#print(`         actual    ${actual}${because ? `. ${because}` : ''}`);
    this.#print(`         proof     ${evidence}\n`);
  }

  /** Says how many cases went as expected, and names the others. */
  summary(): void {
    this.#print(`  ${this.#cases - this.#failed.length} of ${this.#cases} results are the expected ones.`);
    for (const title of this.#failed) this.#print(`  ${styleText('red', 'Not as expected:')} ${title}`);
  }
}
